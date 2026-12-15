import {
  planningWorksheetForYear,
  planningWorksheetForEvent,
  knownPlanningWorksheets,
  rowOnOtherTabMessage,
} from '../../server/planning-sheet-sync-service';

// Each year has its own planning-sheet tab, and both 2026 and 2027 are live
// while 2026 winds down: a 2026 event must not be written to the 2027 tab.
describe('planning sheet tab by event year', () => {
  const saved = process.env.PLANNING_SHEET_WORKSHEET_NAME;
  beforeEach(() => {
    delete process.env.PLANNING_SHEET_WORKSHEET_NAME;
  });
  afterAll(() => {
    if (saved === undefined) delete process.env.PLANNING_SHEET_WORKSHEET_NAME;
    else process.env.PLANNING_SHEET_WORKSHEET_NAME = saved;
  });

  it('maps each year to its own tab', () => {
    expect(planningWorksheetForYear(2026)).toBe('2026 Groups');
    expect(planningWorksheetForYear(2027)).toBe('Preliminary 2027');
  });

  it('uses the default tab for a year without one, or no date', () => {
    expect(planningWorksheetForYear(2028)).toBe('Preliminary 2027');
    expect(planningWorksheetForYear(null)).toBe('Preliminary 2027');
    process.env.PLANNING_SHEET_WORKSHEET_NAME = 'Some Tab';
    expect(planningWorksheetForYear(2028)).toBe('Some Tab');
    // A year with its own tab is not overridden by the default.
    expect(planningWorksheetForYear(2026)).toBe('2026 Groups');
  });

  it('routes by the scheduled date, else the desired date', () => {
    // Date-only columns arrive as midnight UTC.
    expect(
      planningWorksheetForEvent({ scheduledEventDate: new Date('2026-12-31T00:00:00.000Z') })
    ).toBe('2026 Groups');
    expect(
      planningWorksheetForEvent({
        scheduledEventDate: new Date('2027-01-01T00:00:00.000Z'),
        desiredEventDate: new Date('2026-12-20T00:00:00.000Z'),
      })
    ).toBe('Preliminary 2027');
    expect(
      planningWorksheetForEvent({ scheduledEventDate: null, desiredEventDate: new Date('2026-12-20T00:00:00.000Z') })
    ).toBe('2026 Groups');
    expect(planningWorksheetForEvent({})).toBe('Preliminary 2027');
  });

  it('lists every tab the app writes to', () => {
    expect(knownPlanningWorksheets()).toEqual(['2026 Groups', 'Preliminary 2027']);
  });
});

describe('row on another year tab', () => {
  it('tells the planner where the old row is and what to do', () => {
    expect(
      rowOnOtherTabMessage({ worksheetName: '2026 Groups', rowIndex: 214 }, 'Preliminary 2027')
    ).toBe(
      'This event is already on the "2026 Groups" tab (row 214), but its date now puts it on "Preliminary 2027". Move or delete that row in the sheet first, then push again.'
    );
  });
});
