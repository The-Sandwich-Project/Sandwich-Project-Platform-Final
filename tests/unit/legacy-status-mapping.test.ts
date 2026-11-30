import {
  ASSIGNABLE_STATUSES,
  proposeStatusMapping,
  statusNeedsMapping,
  type LegacyStatusRow,
} from '../../server/utils/legacy-status-mapping';

const now = new Date('2026-11-30T15:00:00Z');
const row = (
  status: string | null,
  extra: Partial<LegacyStatusRow> = {}
): LegacyStatusRow => ({
  id: 1,
  status,
  scheduledEventDate: null,
  desiredEventDate: null,
  message: null,
  ...extra,
});

describe('statusNeedsMapping', () => {
  it.each([
    ['contact_completed'],
    [''],
    [null],
    ['postponed'],
    ['rescheduled'],
    ['Scheduled'],
  ])('flags %p', (s) => expect(statusNeedsMapping(s)).toBe(true));
  it.each([['new'], ['in_process'], ['scheduled'], ['standby'], ['non_event']])(
    'does not flag %p',
    (s) => expect(statusNeedsMapping(s)).toBe(false)
  );
});

describe('proposeStatusMapping', () => {
  it('retired rescheduled with a date -> scheduled', () => {
    expect(
      proposeStatusMapping(
        row('rescheduled', { scheduledEventDate: '2026-12-10' }),
        now
      ).toStatus
    ).toBe('scheduled');
  });

  it('retired rescheduled without a date -> in_process (needs new date)', () => {
    expect(proposeStatusMapping(row('rescheduled'), now).toStatus).toBe(
      'in_process'
    );
  });

  it('case/spacing variants map to the canonical status', () => {
    expect(proposeStatusMapping(row(' Scheduled '), now).toStatus).toBe(
      'scheduled'
    );
    expect(proposeStatusMapping(row('Canceled'), now).toStatus).toBe(
      'cancelled'
    );
    expect(proposeStatusMapping(row('In Progress'), now).toStatus).toBe(
      'in_process'
    );
  });

  it('postponed -> standby, with a note when the date has passed', () => {
    const future = proposeStatusMapping(
      row('postponed', { desiredEventDate: '2027-01-10' }),
      now
    );
    expect(future.toStatus).toBe('standby');
    const past = proposeStatusMapping(
      row('postponed', { desiredEventDate: '2026-01-10' }),
      now
    );
    expect(past.toStatus).toBe('standby');
    expect(past.notes.join(' ')).toMatch(/date has passed/);
  });

  it('contact_completed from the contact flow -> in_process', () => {
    expect(proposeStatusMapping(row('contact_completed'), now).toStatus).toBe(
      'in_process'
    );
  });

  it('contact_completed from the Excel import gets no proposal', () => {
    const p = proposeStatusMapping(
      row('contact_completed', { message: 'Imported from Excel file' }),
      now
    );
    expect(p.toStatus).toBeNull();
  });

  it.each([[''], ['   '], [null], ['contacted'], ['pending'], ['constructor']])(
    'does not guess for %p',
    (s) => expect(proposeStatusMapping(row(s), now).toStatus).toBeNull()
  );

  it('never proposes a retired status', () => {
    for (const s of [
      'rescheduled',
      'Rescheduled',
      'postponed',
      'contact_completed',
      'Scheduled',
    ]) {
      const to = proposeStatusMapping(row(s), now).toStatus;
      if (to) expect(ASSIGNABLE_STATUSES).toContain(to);
    }
    expect(ASSIGNABLE_STATUSES).not.toContain('rescheduled');
  });
});

describe('planReviewedStatusMove (same rules as a status change in the app)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const {
    planReviewedStatusMove,
  } = require('../../server/utils/legacy-status-mapping');
  const base = {
    status: 'contact_completed',
    scheduledEventDate: null,
    desiredEventDate: null,
    isConfirmed: false,
    showOnVolunteerHub: false,
  };

  it.each([['declined'], ['cancelled'], ['non_event']])(
    'blocks %p without a reason or note',
    (to) => {
      const plan = planReviewedStatusMove(base, to, now);
      expect(plan.ok).toBe(false);
    }
  );

  it('allows declined when a note satisfies the reason', () => {
    const plan = planReviewedStatusMove(
      { ...base, planningNotes: 'Group decided not to host' },
      'declined',
      now
    );
    expect(plan).toEqual({ ok: true, fields: { declinedAt: now } });
  });

  it('blocks scheduled with no event date', () => {
    expect(planReviewedStatusMove(base, 'scheduled', now).ok).toBe(false);
  });

  it('scheduling copies the desired date, confirms and shows on the Volunteer Hub', () => {
    const plan = planReviewedStatusMove(
      { ...base, desiredEventDate: '2027-01-10' },
      'scheduled',
      now
    );
    expect(plan.ok).toBe(true);
    expect(plan.fields).toMatchObject({
      scheduledEventDate: '2027-01-10',
      isConfirmed: true,
      showOnVolunteerHub: true,
      needsNewDateSince: null,
    });
  });

  it('a retired rescheduled event keeps its confirmed/Hub flags when it becomes scheduled', () => {
    const plan = planReviewedStatusMove(
      { ...base, status: 'rescheduled', scheduledEventDate: '2026-12-20' },
      'scheduled',
      now
    );
    expect(plan.ok).toBe(true);
    expect(plan.fields.isConfirmed).toBeUndefined();
    expect(plan.fields.showOnVolunteerHub).toBeUndefined();
  });

  it('"Rescheduled " with no date going to in_process gets the needs-new-date marker', () => {
    const plan = planReviewedStatusMove(
      { ...base, status: 'Rescheduled ' },
      'in_process',
      now
    );
    expect(plan).toEqual({ ok: true, fields: { needsNewDateSince: now } });
  });

  it('completed confirms; standby gets its stamp and check-back date', () => {
    expect(planReviewedStatusMove(base, 'completed', now).fields).toMatchObject(
      { isConfirmed: true }
    );
    const standby = planReviewedStatusMove(
      { ...base, status: 'postponed' },
      'standby',
      now
    );
    expect(standby.fields.standbyMarkedAt).toEqual(now);
    expect(standby.fields.standbyExpectedDate).toBeInstanceOf(Date);
  });
});
