import {
  ASSIGNABLE_STATUSES,
  proposeStatusMapping,
  statusNeedsMapping,
  type LegacyStatusRow,
} from '../../server/utils/legacy-status-mapping';

const now = new Date('2026-11-30T15:00:00Z');
const row = (status: string | null, extra: Partial<LegacyStatusRow> = {}): LegacyStatusRow => ({
  id: 1,
  status,
  scheduledEventDate: null,
  desiredEventDate: null,
  message: null,
  ...extra,
});

describe('statusNeedsMapping', () => {
  it.each([['contact_completed'], [''], [null], ['postponed'], ['rescheduled'], ['Scheduled']])(
    'flags %p',
    (s) => expect(statusNeedsMapping(s)).toBe(true),
  );
  it.each([['new'], ['in_process'], ['scheduled'], ['standby'], ['non_event']])('does not flag %p', (s) =>
    expect(statusNeedsMapping(s)).toBe(false),
  );
});

describe('proposeStatusMapping', () => {
  it('retired rescheduled with a date -> scheduled', () => {
    expect(proposeStatusMapping(row('rescheduled', { scheduledEventDate: '2026-12-10' }), now).toStatus).toBe('scheduled');
  });

  it('retired rescheduled without a date -> in_process (needs new date)', () => {
    expect(proposeStatusMapping(row('rescheduled'), now).toStatus).toBe('in_process');
  });

  it('case/spacing variants map to the canonical status', () => {
    expect(proposeStatusMapping(row(' Scheduled '), now).toStatus).toBe('scheduled');
    expect(proposeStatusMapping(row('Canceled'), now).toStatus).toBe('cancelled');
    expect(proposeStatusMapping(row('In Progress'), now).toStatus).toBe('in_process');
  });

  it('postponed -> standby, with a note when the date has passed', () => {
    const future = proposeStatusMapping(row('postponed', { desiredEventDate: '2027-01-10' }), now);
    expect(future.toStatus).toBe('standby');
    const past = proposeStatusMapping(row('postponed', { desiredEventDate: '2026-01-10' }), now);
    expect(past.toStatus).toBe('standby');
    expect(past.notes.join(' ')).toMatch(/date has passed/);
  });

  it('contact_completed from the contact flow -> in_process', () => {
    expect(proposeStatusMapping(row('contact_completed'), now).toStatus).toBe('in_process');
  });

  it('contact_completed from the Excel import gets no proposal', () => {
    const p = proposeStatusMapping(row('contact_completed', { message: 'Imported from Excel file' }), now);
    expect(p.toStatus).toBeNull();
  });

  it.each([[''], ['   '], [null], ['contacted'], ['pending'], ['constructor']])(
    'does not guess for %p',
    (s) => expect(proposeStatusMapping(row(s), now).toStatus).toBeNull(),
  );

  it('never proposes a retired status', () => {
    for (const s of ['rescheduled', 'Rescheduled', 'postponed', 'contact_completed', 'Scheduled']) {
      const to = proposeStatusMapping(row(s), now).toStatus;
      if (to) expect(ASSIGNABLE_STATUSES).toContain(to);
    }
    expect(ASSIGNABLE_STATUSES).not.toContain('rescheduled');
  });
});
