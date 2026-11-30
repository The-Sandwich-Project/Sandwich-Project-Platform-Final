/**
 * Driver coverage: the ONE definition of "does this event still need drivers"
 * used by the Dashboard, the Events Ops Dashboard, Driver Planning and the
 * event list's "needs driver" filter. Before this, each page had its own rule
 * and they disagreed (some counted the van driver or DHL van as a regular
 * driver, some counted tentative drivers as filled, one read a
 * `driversArranged` flag nothing in the app sets).
 *
 * Rules (planning team):
 *  - Regular drivers and the van driver are SEPARATE needs. A van driver never
 *    fills a regular driver slot, and an unfilled van slot means the event is
 *    not covered. Regular drivers can't sign up for the van slot.
 *  - A regular driver slot is in one of three states:
 *      filled  — a confirmed driver
 *      pending — a tentative driver ("?"): not filled, but don't recruit for
 *                it until that person is confirmed or removed
 *      open    — nobody: needs recruiting
 *  - The van need is met by an assigned van driver or a DHL van.
 *  - Self-transport events need neither.
 */

type DriverCoverageInput = {
  selfTransport?: boolean | null;
  driversNeeded?: number | null;
  /** JSONB map keyed by driver id (object, JSON string, or null). */
  driverDetails?: unknown;
  assignedDriverIds?: string[] | string | null;
  tentativeDriverIds?: string[] | string | null;
  vanDriverNeeded?: boolean | null;
  assignedVanDriverId?: string | null;
  isDhlVan?: boolean | null;
};

export type DriverCoverage = {
  driversNeeded: number;
  /** Confirmed regular drivers (tentative people excluded). */
  confirmedDrivers: number;
  /** Tentative regular drivers, capped at the slots not already filled. */
  pendingDrivers: number;
  /** Regular slots nobody holds, not even tentatively. */
  openDriverSlots: number;
  /** Recruit regular drivers: there is at least one open slot. */
  needsDriverRecruitment: boolean;
  /** Short on confirmed drivers only because someone is tentative. */
  awaitingDriverConfirmation: boolean;
  /** A van driver is needed and neither a van driver nor a DHL van is assigned. */
  needsVanDriver: boolean;
  /** Nothing outstanding: every regular slot confirmed and the van need met. */
  fullyCovered: boolean;
};

/** Reads an id list stored as a JS array or a Postgres array string ("{a,b}"). */
export function readIdList(value: string[] | string | null | undefined): string[] {
  if (!value) return [];
  if (Array.isArray(value)) return value.filter(Boolean).map(String);
  const cleaned = value.replace(/^{|}$/g, '');
  if (!cleaned) return [];
  return (cleaned.match(/"[^"]*"|[^",]+/g) || [])
    .map((s) => s.replace(/"/g, '').trim())
    .filter(Boolean);
}

function readDetailKeys(details: unknown): string[] | null {
  if (!details) return null;
  let parsed: unknown = details;
  if (typeof details === 'string') {
    try {
      parsed = JSON.parse(details);
    } catch {
      return null;
    }
  }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    return Object.keys(parsed as Record<string, unknown>);
  }
  return null;
}

/**
 * Confirmed regular driver ids. driverDetails is the source of truth when
 * present (same as client assignment-utils), else the legacy array. Tentative
 * people can appear in either, so they're removed.
 */
export function confirmedDriverIds(event: DriverCoverageInput): string[] {
  const tentative = new Set(readIdList(event.tentativeDriverIds));
  const ids = readDetailKeys(event.driverDetails) ?? readIdList(event.assignedDriverIds);
  return Array.from(new Set(ids)).filter((id) => !tentative.has(id));
}

export function getDriverCoverage(event: DriverCoverageInput): DriverCoverage {
  if (event.selfTransport) {
    return {
      driversNeeded: 0,
      confirmedDrivers: 0,
      pendingDrivers: 0,
      openDriverSlots: 0,
      needsDriverRecruitment: false,
      awaitingDriverConfirmation: false,
      needsVanDriver: false,
      fullyCovered: true,
    };
  }

  const driversNeeded = Math.max(0, Number(event.driversNeeded) || 0);
  const confirmed = confirmedDriverIds(event);
  const confirmedSet = new Set(confirmed);
  const tentative = Array.from(new Set(readIdList(event.tentativeDriverIds))).filter(
    (id) => !confirmedSet.has(id),
  );

  const unfilled = Math.max(0, driversNeeded - confirmed.length);
  const pendingDrivers = Math.min(tentative.length, unfilled);
  const openDriverSlots = unfilled - pendingDrivers;

  const needsVanDriver = !!event.vanDriverNeeded && !event.assignedVanDriverId && !event.isDhlVan;

  return {
    driversNeeded,
    confirmedDrivers: confirmed.length,
    pendingDrivers,
    openDriverSlots,
    needsDriverRecruitment: openDriverSlots > 0,
    awaitingDriverConfirmation: openDriverSlots === 0 && pendingDrivers > 0,
    needsVanDriver,
    fullyCovered: unfilled === 0 && !needsVanDriver,
  };
}
