// The van driver (VD) is its own need, separate from regular drivers (D).
// "Update from this row" must never turn a VD entry into a regular driver.

// Stub the DB and logger: importing the sheet service must never open a real
// database connection from a test.
jest.mock('../../server/db', () => ({ db: {} }));
jest.mock('../../server/utils/production-safe-logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), log: jest.fn() },
}));

import {
  buildRowUpdatePlan,
  parsePlanningStaffing,
  planToken,
  selectUpdates,
  staffingForNewEvent,
  type MatchableUser,
  type RowUpdateEvent,
  type SheetRowData,
} from '../../server/services/planning-sheet-row-update';
import {
  formatStaffingColumn,
  parseStaffingColumn,
  staffingInfoForEvent,
} from '../../server/planning-sheet-sync-service';

const USERS: MatchableUser[] = [
  { id: 'u-katie', firstName: 'Katie', lastName: 'Long', displayName: null },
  { id: 'u-kim', firstName: 'Kim', lastName: 'Lee', displayName: null },
  { id: 'u-ann', firstName: 'Ann', lastName: 'Smith', displayName: null },
  { id: 'u-sam', firstName: 'Sam', lastName: 'Park', displayName: null },
];

function makeEvent(overrides: Partial<RowUpdateEvent> = {}): RowUpdateEvent {
  return {
    id: 7,
    organizationName: 'Test Group',
    status: 'scheduled',
    scheduledEventDate: '2026-11-14T12:00:00',
    desiredEventDate: null,
    eventStartTime: null,
    eventEndTime: null,
    pickupTime: null,
    estimatedSandwichCount: 200,
    actualSandwichCount: null,
    sandwichTypes: [{ type: 'deli', quantity: 200 }],
    firstName: 'Pat',
    lastName: 'Doe',
    email: 'pat@example.com',
    phone: null,
    eventAddress: '1 Main St',
    deliveryDestination: null,
    driversNeeded: 0,
    speakersNeeded: 0,
    volunteersNeeded: 0,
    vanDriverNeeded: false,
    assignedDriverIds: null,
    assignedSpeakerIds: null,
    assignedVolunteerIds: null,
    driverDetails: null,
    speakerDetails: null,
    volunteerDetails: null,
    ...overrides,
  };
}

const row = (Staffing: string): SheetRowData => ({
  date: '2026-11-14',
  'Group Name': 'Test Group',
  'Estimate # sandwiches': '200',
  'Deli or PBJ?': 'Deli',
  Staffing,
  'Contact Name': 'Pat Doe',
  'Email Address': 'pat@example.com',
  Address: '1 Main St',
});

const NO_DRIVERS = () => makeEvent();
const WITH_DRIVER = () =>
  makeEvent({ driversNeeded: 1, assignedDriverIds: ['u-kim'], driverDetails: { 'u-kim': { name: 'Kim Lee' } } });

const fieldsOf = (event: RowUpdateEvent, cell: string) =>
  buildRowUpdatePlan(event, row(cell), USERS).changes.map((c) => c.field);

describe('parsePlanningStaffing keeps VD out of the regular driver role', () => {
  it.each(['VD', 'VD1', 'VD: Sam', 'Van driver: Sam'])('%s: van only, no regular driver', (cell) => {
    const p = parsePlanningStaffing(cell);
    expect(p.driver).toMatchObject({ listed: false, names: [], slots: 0, open: 0, emptySlots: 0, van: true });
  });

  it('VD: Sam names the van driver', () => {
    expect(parsePlanningStaffing('VD: Sam').driver.vanNames).toEqual(['Sam']);
  });

  it('D: Katie, VD: Sam: Katie is the regular driver, Sam the van driver', () => {
    const p = parsePlanningStaffing('D: Katie, VD: Sam');
    expect(p.driver).toMatchObject({ listed: true, names: ['Katie'], slots: 1, van: true, vanNames: ['Sam'] });
  });

  it('D1, VD1: one open regular slot and an open van slot', () => {
    const p = parsePlanningStaffing('D1, VD1');
    expect(p.driver).toMatchObject({ listed: true, names: [], open: 1, countStated: true, van: true, vanNames: [] });
  });

  it('V: Ann, VD: a volunteer and the van, no regular driver', () => {
    const p = parsePlanningStaffing('V: Ann, VD');
    expect(p.driver).toMatchObject({ listed: false, van: true });
    expect(p.volunteer).toMatchObject({ listed: true, names: ['Ann'] });
  });

  it('V/D is still volunteer AND regular driver, not van', () => {
    const p = parsePlanningStaffing('V/D: Ann');
    expect(p.driver).toMatchObject({ listed: true, names: ['Ann'], van: false });
    expect(p.volunteer).toMatchObject({ listed: true, names: ['Ann'] });
  });

  it('a blank cell lists nothing', () => {
    const p = parsePlanningStaffing('');
    expect(p.driver).toMatchObject({ listed: false, van: false });
  });
});

describe('buildRowUpdatePlan: VD changes only the van fields', () => {
  it.each(['VD', 'VD1'])('%s on an event with no drivers: only "van driver needed"', (cell) => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), row(cell), USERS);
    expect(plan.changes.map((c) => c.field)).toEqual(['vanDriverNeeded']);
    expect(plan.updates).toEqual({ vanDriverNeeded: true });
  });

  it('VD: Sam on an event with no drivers: van needed + van driver name, no regular driver', () => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), row('VD: Sam'), USERS);
    expect(plan.changes.map((c) => c.field)).toEqual(['vanDriverNeeded', 'vanDriver']);
    expect(plan.updates).toEqual({ vanDriverNeeded: true, customVanDriverName: 'Sam' });
  });

  it.each(['VD', 'VD1', 'VD: Sam'])('%s leaves an existing regular driver alone', (cell) => {
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row(cell), USERS);
    expect(plan.updatesByField.drivers).toBeUndefined();
    expect(plan.updates.driversNeeded).toBeUndefined();
    expect(plan.updates.assignedDriverIds).toBeUndefined();
    expect(plan.updates.vanDriverNeeded).toBe(true);
    expect(plan.notes.some((n) => n.includes('only a van driver'))).toBe(true);
  });

  it('D: Katie, VD: Sam on an event with no drivers: Katie as driver, Sam as van driver', () => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), row('D: Katie, VD: Sam'), USERS);
    expect(plan.updatesByField.drivers).toMatchObject({ driversNeeded: 1, assignedDriverIds: ['u-katie'] });
    expect(plan.updates).toMatchObject({ vanDriverNeeded: true, customVanDriverName: 'Sam' });
  });

  it('D: Katie, VD: Sam on an event with Kim driving: Katie replaces Kim', () => {
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row('D: Katie, VD: Sam'), USERS);
    expect(plan.updatesByField.drivers).toMatchObject({ driversNeeded: 1, assignedDriverIds: ['u-katie'] });
    expect(plan.updates.customVanDriverName).toBe('Sam');
  });

  it('D1, VD1 on an event with no drivers: 1 regular driver needed (not 2), van needed', () => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), row('D1, VD1'), USERS);
    expect(plan.updates).toEqual({ driversNeeded: 1, vanDriverNeeded: true });
  });

  it('D: Kim, VD1 on an event with Kim driving: only "van driver needed"', () => {
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row('D: Kim, VD1'), USERS);
    expect(plan.changes.map((c) => c.field)).toEqual(['vanDriverNeeded']);
  });

  it('D1, VD1 on an event with Kim driving: the D entry governs drivers as before, VD adds only the van', () => {
    // A listed D role with no names means nobody is assigned (unchanged
    // behavior for plain D cells); the VD1 adds no second driver slot.
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row('D1, VD1'), USERS);
    expect(plan.updatesByField.drivers).toMatchObject({ driversNeeded: 1, assignedDriverIds: null });
    expect(plan.updates.vanDriverNeeded).toBe(true);
  });

  it('V: Ann, VD on an event with no drivers: volunteer + van, no regular driver', () => {
    expect(fieldsOf(NO_DRIVERS(), 'V: Ann, VD').sort()).toEqual(['vanDriverNeeded', 'volunteers']);
  });

  it('V: Ann, VD leaves an existing regular driver alone', () => {
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row('V: Ann, VD'), USERS);
    expect(plan.updatesByField.drivers).toBeUndefined();
  });

  it('V: Ann (no D, no VD) still clears regular drivers: the role was removed', () => {
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row('V: Ann'), USERS);
    expect(plan.updatesByField.drivers).toMatchObject({ driversNeeded: 0, assignedDriverIds: null });
  });

  it('V/D: Ann on an event with no drivers: Ann drives and volunteers, no van', () => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), row('V/D: Ann'), USERS);
    expect(plan.updatesByField.drivers).toMatchObject({ driversNeeded: 1, assignedDriverIds: ['u-ann'] });
    expect(plan.updates.vanDriverNeeded).toBeUndefined();
  });

  it('V/D: Ann replaces Kim, since the regular driver role is listed', () => {
    const plan = buildRowUpdatePlan(WITH_DRIVER(), row('V/D: Ann'), USERS);
    expect(plan.updatesByField.drivers).toMatchObject({ assignedDriverIds: ['u-ann'] });
  });

  it('a blank cell changes no staffing', () => {
    expect(fieldsOf(NO_DRIVERS(), '')).toEqual([]);
    expect(fieldsOf(WITH_DRIVER(), '')).toEqual([]);
  });

  it('a VD-only cell is not treated as unreadable', () => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), row('VD'), USERS);
    expect(plan.notes.some((n) => n.includes("Couldn't read the staffing cell"))).toBe(false);
  });

  it('VD plus a van time on the row offers "van needed" once', () => {
    const plan = buildRowUpdatePlan(NO_DRIVERS(), { ...row('VD'), 'Van Needed For': 'Just Transport' }, USERS);
    expect(plan.changes.filter((c) => c.field === 'vanDriverNeeded')).toHaveLength(1);
    expect(plan.updates.vanDriverNeeded).toBe(true);
  });

  it('VD plus a van purpose: saving only the purpose still marks the van needed', () => {
    const event = NO_DRIVERS();
    const plan = buildRowUpdatePlan(event, { ...row('VD'), 'Van Needed For': 'Just Transport' }, USERS);
    expect(selectUpdates(plan, ['vanNeededFor'], event).updates).toMatchObject({ vanNeededFor: 'transport', vanDriverNeeded: true });
  });

  it('the token is stable between preview and apply', () => {
    const event = WITH_DRIVER();
    const a = buildRowUpdatePlan(event, row('VD: Sam'), USERS);
    const b = buildRowUpdatePlan(event, row('VD: Sam'), USERS);
    expect(planToken(event, a)).toBe(planToken(event, b));
  });
});

describe('create path (Send row to app)', () => {
  it.each(['VD', 'VD1', 'VD: Sam'])('%s: van needed, no regular drivers', (cell) => {
    const s = staffingForNewEvent(cell);
    expect(s).toMatchObject({ driversNeeded: 0, assignedDriverNames: [], vanDriverNeeded: true });
  });

  it('D: Katie, VD: Sam', () => {
    expect(staffingForNewEvent('D: Katie, VD: Sam')).toMatchObject({
      driversNeeded: 1,
      assignedDriverNames: ['Katie'],
      vanDriverNeeded: true,
      customVanDriverName: 'Sam',
    });
  });

  it('D1, VD1', () => {
    expect(staffingForNewEvent('D1, VD1')).toMatchObject({ driversNeeded: 1, vanDriverNeeded: true, customVanDriverName: null });
  });
});

describe('parseStaffingColumn', () => {
  it('VD alone: no regular driver needed, van flagged', () => {
    expect(parseStaffingColumn('VD: Sam').driver).toMatchObject({ needed: false, assigned: null, isVanDriver: true });
  });
});

describe('push (app -> sheet) writes the van separately, and reading it back changes nothing', () => {
  const push = (e: Parameters<typeof staffingInfoForEvent>[0], drivers: string[], volunteers: string[] = [], van: string[] = []) =>
    formatStaffingColumn(staffingInfoForEvent(e, drivers, volunteers, van));

  it('writes regular drivers under D and the van under VD', () => {
    expect(push({ driversNeeded: 2, vanDriverNeeded: true }, ['Katie Long'])).toBe('D: Katie Long, D1, VD1');
    expect(push({ driversNeeded: 1, vanDriverNeeded: true }, ['Katie Long'], [], ['Sam Park'])).toBe('D: Katie Long, VD: Sam Park');
    expect(push({ driversNeeded: 0, vanDriverNeeded: true }, [])).toBe('VD1');
    expect(push({ driversNeeded: 0, vanDriverNeeded: true }, [], ['Ann Smith'], ['Sam Park'])).toBe('VD: Sam Park, V: Ann Smith');
  });

  it('a DHL van needs no van driver, so no VD is written', () => {
    expect(push({ driversNeeded: 1, vanDriverNeeded: true, isDhlVan: true }, ['Katie Long'])).toBe('D: Katie Long');
  });

  const roundTrip = (event: RowUpdateEvent, drivers: string[], van: string[] = []) => {
    const cell = push(event, drivers, [], van);
    return { cell, plan: buildRowUpdatePlan(event, row(cell), USERS) };
  };

  it('van-only event round-trips with no changes', () => {
    const { plan } = roundTrip(makeEvent({ vanDriverNeeded: true }), []);
    expect(plan.changes).toEqual([]);
  });

  it('van + named van driver round-trips with no changes', () => {
    const { plan } = roundTrip(makeEvent({ vanDriverNeeded: true, customVanDriverName: 'Sam Park' }), [], ['Sam Park']);
    expect(plan.changes).toEqual([]);
  });

  it('regular driver + van round-trips with no extra drivers', () => {
    const event = makeEvent({ driversNeeded: 2, assignedDriverIds: ['u-katie'], vanDriverNeeded: true });
    const { cell, plan } = roundTrip(event, ['Katie Long']);
    expect(cell).toBe('D: Katie Long, D1, VD1');
    expect(plan.changes).toEqual([]);
  });

  it('a linked van driver round-trips with no changes', () => {
    const event = makeEvent({ driversNeeded: 1, assignedDriverIds: ['u-katie'], vanDriverNeeded: true, assignedVanDriverId: 'u-sam' });
    const { plan } = roundTrip(event, ['Katie Long'], ['Sam Park']);
    expect(plan.changes).toEqual([]);
  });
});
