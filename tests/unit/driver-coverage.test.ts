import { getDriverCoverage, confirmedDriverIds } from '../../shared/driver-coverage';

describe('getDriverCoverage', () => {
  it('open slot when fewer confirmed drivers than needed', () => {
    const c = getDriverCoverage({ driversNeeded: 2, assignedDriverIds: ['a'] });
    expect(c.openDriverSlots).toBe(1);
    expect(c.needsDriverRecruitment).toBe(true);
    expect(c.fullyCovered).toBe(false);
  });

  it('fully covered when every slot is confirmed and no van is needed', () => {
    const c = getDriverCoverage({ driversNeeded: 2, assignedDriverIds: ['a', 'b'] });
    expect(c.needsDriverRecruitment).toBe(false);
    expect(c.fullyCovered).toBe(true);
  });

  describe('tentative drivers', () => {
    it('hold their slot: no recruiting, but not covered', () => {
      const c = getDriverCoverage({
        driversNeeded: 1,
        assignedDriverIds: ['a'],
        tentativeDriverIds: ['a'],
      });
      expect(c.confirmedDrivers).toBe(0);
      expect(c.pendingDrivers).toBe(1);
      expect(c.openDriverSlots).toBe(0);
      expect(c.needsDriverRecruitment).toBe(false);
      expect(c.awaitingDriverConfirmation).toBe(true);
      expect(c.fullyCovered).toBe(false);
    });

    it('only hold as many slots as are unfilled', () => {
      const c = getDriverCoverage({
        driversNeeded: 3,
        assignedDriverIds: ['a'],
        tentativeDriverIds: ['b', 'c', 'd'],
      });
      expect(c.pendingDrivers).toBe(2);
      expect(c.openDriverSlots).toBe(0);
    });

    it('a tentative driver plus an empty slot still needs recruiting', () => {
      const c = getDriverCoverage({ driversNeeded: 2, tentativeDriverIds: ['b'] });
      expect(c.pendingDrivers).toBe(1);
      expect(c.openDriverSlots).toBe(1);
      expect(c.needsDriverRecruitment).toBe(true);
      expect(c.awaitingDriverConfirmation).toBe(false);
    });

    it('reads the Postgres array string format', () => {
      const c = getDriverCoverage({ driversNeeded: 1, tentativeDriverIds: '{"b"}' });
      expect(c.pendingDrivers).toBe(1);
    });
  });

  describe('van driver is a separate need', () => {
    it('a van driver does not fill a regular slot', () => {
      const c = getDriverCoverage({
        driversNeeded: 2,
        assignedDriverIds: ['a'],
        vanDriverNeeded: true,
        assignedVanDriverId: 'v',
      });
      expect(c.openDriverSlots).toBe(1);
      expect(c.needsDriverRecruitment).toBe(true);
      expect(c.needsVanDriver).toBe(false);
    });

    it('a DHL van does not fill a regular slot', () => {
      const c = getDriverCoverage({ driversNeeded: 1, isDhlVan: true, vanDriverNeeded: true });
      expect(c.needsDriverRecruitment).toBe(true);
      expect(c.needsVanDriver).toBe(false);
    });

    it('unfilled van slot means not covered, even with all regular drivers', () => {
      const c = getDriverCoverage({
        driversNeeded: 1,
        assignedDriverIds: ['a'],
        vanDriverNeeded: true,
      });
      expect(c.needsDriverRecruitment).toBe(false);
      expect(c.needsVanDriver).toBe(true);
      expect(c.fullyCovered).toBe(false);
    });

    it('van-only events need a van driver and no regular drivers', () => {
      const c = getDriverCoverage({ driversNeeded: 0, vanDriverNeeded: true });
      expect(c.needsDriverRecruitment).toBe(false);
      expect(c.needsVanDriver).toBe(true);
    });
  });

  it('self-transport needs nothing', () => {
    const c = getDriverCoverage({ selfTransport: true, driversNeeded: 2, vanDriverNeeded: true });
    expect(c.needsDriverRecruitment).toBe(false);
    expect(c.needsVanDriver).toBe(false);
    expect(c.fullyCovered).toBe(true);
  });

  it('ignores driversArranged (no UI sets it)', () => {
    const c = getDriverCoverage({ driversNeeded: 1, driversArranged: true } as any);
    expect(c.needsDriverRecruitment).toBe(true);
  });
});

describe('confirmedDriverIds', () => {
  it('prefers driverDetails over the legacy array', () => {
    expect(confirmedDriverIds({ driverDetails: { a: {}, b: {} }, assignedDriverIds: ['a'] })).toEqual(['a', 'b']);
  });

  it('parses driverDetails stored as a JSON string', () => {
    expect(confirmedDriverIds({ driverDetails: '{"a":{}}' })).toEqual(['a']);
  });

  it('drops tentative people and blanks', () => {
    expect(
      confirmedDriverIds({ assignedDriverIds: ['a', '', 'b'], tentativeDriverIds: ['b'] }),
    ).toEqual(['a']);
  });
});
