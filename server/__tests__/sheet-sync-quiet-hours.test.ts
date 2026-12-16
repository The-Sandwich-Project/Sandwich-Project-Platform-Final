import {
  isInSheetSyncQuietHours,
  quietHoursDurationMs,
  SHEET_SYNC_QUIET_HOURS,
} from '../config/sheet-sync-quiet-hours';

// Times are given in UTC; comments show the Eastern wall-clock time.
describe('isInSheetSyncQuietHours (11pm–6am America/New_York)', () => {
  it.each([
    // Winter (EST, UTC-5)
    ['2026-01-15T03:59:00Z', false], // 10:59 PM EST
    ['2026-01-15T04:00:00Z', true], //  11:00 PM EST
    ['2026-01-15T05:30:00Z', true], //  12:30 AM EST
    ['2026-01-15T10:59:00Z', true], //   5:59 AM EST
    ['2026-01-15T11:00:00Z', false], //  6:00 AM EST
    ['2026-01-15T17:00:00Z', false], // 12:00 PM EST
    // Summer (EDT, UTC-4): same wall-clock window, different UTC hours
    ['2026-07-15T02:59:00Z', false], // 10:59 PM EDT
    ['2026-07-15T03:00:00Z', true], //  11:00 PM EDT
    ['2026-07-15T09:59:00Z', true], //   5:59 AM EDT
    ['2026-07-15T10:00:00Z', false], //  6:00 AM EDT
    // A UTC hour that is quiet in winter but not in summer
    ['2026-01-15T10:30:00Z', true], //   5:30 AM EST
    ['2026-07-15T10:30:00Z', false], //  6:30 AM EDT
  ])('%s -> %s', (iso, expected) => {
    expect(isInSheetSyncQuietHours(new Date(iso))).toBe(expected);
  });

  it('handles the spring-forward night (2026-03-08)', () => {
    expect(isInSheetSyncQuietHours(new Date('2026-03-08T06:59:00Z'))).toBe(true); // 1:59 AM EST
    expect(isInSheetSyncQuietHours(new Date('2026-03-08T07:00:00Z'))).toBe(true); // 3:00 AM EDT
    expect(isInSheetSyncQuietHours(new Date('2026-03-08T09:59:00Z'))).toBe(true); // 5:59 AM EDT
    expect(isInSheetSyncQuietHours(new Date('2026-03-08T10:00:00Z'))).toBe(false); // 6:00 AM EDT
  });

  it('handles the fall-back night (2026-11-01)', () => {
    expect(isInSheetSyncQuietHours(new Date('2026-11-01T05:30:00Z'))).toBe(true); // 1:30 AM EDT
    expect(isInSheetSyncQuietHours(new Date('2026-11-01T06:30:00Z'))).toBe(true); // 1:30 AM EST
    expect(isInSheetSyncQuietHours(new Date('2026-11-01T10:59:00Z'))).toBe(true); // 5:59 AM EST
    expect(isInSheetSyncQuietHours(new Date('2026-11-01T11:00:00Z'))).toBe(false); // 6:00 AM EST
  });

  it('supports a window that does not cross midnight, and an empty window', () => {
    const daytime = { ...SHEET_SYNC_QUIET_HOURS, startHour: 13, endHour: 15 };
    expect(isInSheetSyncQuietHours(new Date('2026-01-15T18:30:00Z'), daytime)).toBe(true); // 1:30 PM EST
    expect(isInSheetSyncQuietHours(new Date('2026-01-15T20:00:00Z'), daytime)).toBe(false); // 3:00 PM EST
    const none = { ...SHEET_SYNC_QUIET_HOURS, startHour: 5, endHour: 5 };
    expect(isInSheetSyncQuietHours(new Date('2026-01-15T10:30:00Z'), none)).toBe(false);
  });
});

describe('quietHoursDurationMs', () => {
  it('measures windows that cross midnight and ones that do not', () => {
    const hour = 60 * 60 * 1000;
    expect(quietHoursDurationMs()).toBe(7 * hour); // 11pm-6am
    expect(quietHoursDurationMs({ ...SHEET_SYNC_QUIET_HOURS, startHour: 13, endHour: 15 })).toBe(2 * hour);
    expect(quietHoursDurationMs({ ...SHEET_SYNC_QUIET_HOURS, startHour: 5, endHour: 5 })).toBe(0);
  });
});
