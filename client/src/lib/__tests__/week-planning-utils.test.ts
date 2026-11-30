// jest.config.client.js runs this in America/New_York, where the bug showed.
jest.mock('@/lib/logger', () => ({ logger: { log() {}, warn() {}, error() {}, info() {} } }));

import { calculatePlacementTotals } from '../week-planning-utils';

/**
 * Wednesday is the regular distribution day. Event dates arrive as UTC
 * midnight, and new Date() put a Wednesday event on Tuesday evening in
 * Eastern, so it was counted as special placement instead.
 */
describe('calculatePlacementTotals', () => {
  it('counts a Wednesday event as Wednesday, not special placement', () => {
    const totals = calculatePlacementTotals(
      [],
      [
        { desiredEventDate: '2026-12-02T00:00:00.000Z', estimatedSandwichCount: 300 }, // Wed
        { desiredEventDate: '2026-12-03T00:00:00.000Z', estimatedSandwichCount: 200 }, // Thu
      ]
    );
    expect(totals).toEqual({ wednesdayTotal: 300, specialPlacementTotal: 200 });
  });
});
