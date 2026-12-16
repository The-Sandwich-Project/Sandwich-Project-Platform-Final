import {
  claimLastActivePersist,
  releaseLastActivePersist,
  noteUserActive,
  getLastActiveMs,
  recordHeartbeat,
  LAST_ACTIVE_PERSIST_INTERVAL_MS,
} from '../services/device-presence';

describe('last-active throttle', () => {
  it('allows one DB write per user per interval', () => {
    const t0 = 1_000_000_000_000;
    expect(claimLastActivePersist('u1', t0)).toBe(true);
    expect(claimLastActivePersist('u1', t0 + 60_000)).toBe(false);
    expect(claimLastActivePersist('u1', t0 + LAST_ACTIVE_PERSIST_INTERVAL_MS - 1)).toBe(false);
    expect(claimLastActivePersist('u1', t0 + LAST_ACTIVE_PERSIST_INTERVAL_MS)).toBe(true);
    // Other users are independent
    expect(claimLastActivePersist('u2', t0 + 60_000)).toBe(true);
  });

  it('lets the next activity retry after a failed write', () => {
    const t0 = 2_000_000_000_000;
    expect(claimLastActivePersist('u3', t0)).toBe(true);
    releaseLastActivePersist('u3');
    expect(claimLastActivePersist('u3', t0 + 1_000)).toBe(true);
  });

  it('keeps the exact last-active time in memory, including heartbeats', () => {
    expect(getLastActiveMs('nobody')).toBeUndefined();
    noteUserActive('u4', 5_000);
    expect(getLastActiveMs('u4')).toBe(5_000);
    recordHeartbeat('u4', 'Mozilla/5.0 (Macintosh)');
    expect(getLastActiveMs('u4')!).toBeGreaterThan(5_000);
  });
});
