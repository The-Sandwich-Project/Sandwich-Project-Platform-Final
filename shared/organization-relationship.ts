/**
 * Where an organization stands with TSP, from all of its requests and
 * collections. Every organization in the Groups Catalog gets exactly one, so
 * the counts always add up to the number of organizations.
 *
 * The first matching rule wins (an organization that has hosted is "hosted"
 * even if a later request was declined).
 */

export type OrganizationRelationship =
  | 'hosted'
  | 'upcoming'
  | 'date_passed'
  | 'in_progress'
  | 'standby'
  | 'stalled'
  | 'cancelled'
  | 'declined'
  | 'non_event'
  | 'other';

export const ORGANIZATION_RELATIONSHIPS: ReadonlyArray<{
  value: OrganizationRelationship;
  label: string;
  description: string;
}> = [
  { value: 'hosted', label: 'Has hosted', description: 'Held at least one event or logged a sandwich collection' },
  { value: 'upcoming', label: 'First event scheduled', description: "Has an event on the calendar but hasn't hosted yet" },
  { value: 'date_passed', label: 'Date passed, not confirmed', description: "A scheduled event's date has passed but it isn't marked completed" },
  { value: 'in_progress', label: 'Request in progress', description: 'A request is new or in process' },
  { value: 'standby', label: 'On standby', description: 'Waiting on something from the group (date, budget, volunteers…)' },
  { value: 'stalled', label: 'Stopped responding', description: "We couldn't reach them after several tries" },
  { value: 'cancelled', label: 'Cancelled', description: 'A scheduled event was cancelled' },
  { value: 'declined', label: 'Decided not to host', description: 'They chose not to go ahead with an event' },
  { value: 'non_event', label: 'Not an event request', description: 'Only inquiries that were never event requests' },
  { value: 'other', label: 'Other', description: 'Status missing or not recognized' },
];

/** What one catalog entry (a contact/department card) knows about its requests. */
export interface RelationshipEntry {
  hasHostedEvent?: boolean;
  actualSandwichTotal?: number | null;
  /** Status of the entry's most recent request. */
  status?: string | null;
  /** Statuses of every request on the entry (falls back to `status`). */
  requestStatuses?: string[] | null;
}

const STATUS_TO_RELATIONSHIP: Record<string, OrganizationRelationship> = {
  scheduled: 'upcoming',
  rescheduled: 'upcoming',
  past: 'date_passed',
  new: 'in_progress',
  in_process: 'in_progress',
  contacted: 'in_progress',
  standby: 'standby',
  stalled: 'stalled',
  cancelled: 'cancelled',
  declined: 'declined',
  non_event: 'non_event',
};

const PRECEDENCE: OrganizationRelationship[] = ORGANIZATION_RELATIONSHIPS.map((r) => r.value);

export function getOrganizationRelationship(entries: RelationshipEntry[]): OrganizationRelationship {
  if (entries.some((e) => e.hasHostedEvent || (e.actualSandwichTotal ?? 0) > 0)) return 'hosted';

  const found = new Set<OrganizationRelationship>();
  for (const entry of entries) {
    const statuses = entry.requestStatuses?.length ? entry.requestStatuses : [entry.status];
    for (const status of statuses) {
      const key = (status || '').trim().toLowerCase();
      if (key === 'completed' || key === 'contact_completed') {
        found.add('hosted');
      } else {
        found.add(STATUS_TO_RELATIONSHIP[key] ?? 'other');
      }
    }
  }
  return PRECEDENCE.find((r) => found.has(r)) ?? 'other';
}

/** Relationship for each organization name, from a flat list of entries. */
export function getRelationshipsByOrganization<T extends RelationshipEntry & { organizationName: string }>(
  entries: T[],
): Map<string, OrganizationRelationship> {
  const byName = new Map<string, T[]>();
  for (const entry of entries) {
    const list = byName.get(entry.organizationName);
    if (list) list.push(entry);
    else byName.set(entry.organizationName, [entry]);
  }
  const result = new Map<string, OrganizationRelationship>();
  for (const [name, list] of byName) result.set(name, getOrganizationRelationship(list));
  return result;
}
