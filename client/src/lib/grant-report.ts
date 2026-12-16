import type { Host, Recipient, SandwichCollection } from '@shared/schema';
import { normalizeOrgNameForMatch, toDayKey } from '@shared/event-impact-pairing';
import { yearPeriod, type GroupEventActivity, type GroupEventPeriod } from '@shared/group-event-metrics';
import { calculateVolunteerEconomicValueUsd, estimateVolunteerEngagement } from '@shared/volunteer-engagement-metrics';
import { calculateGroupSandwiches } from '@/lib/analytics-utils';
import { getEstimatedSandwichesRange, getPlannedSandwichBreakdown, sumBreakdownRange } from '@/components/recipients/recipient-schedule-utils';
import { getRegionFromCoordinates } from '@/lib/atlanta-regions';
import { normalizeFocusArea } from '@/lib/focus-area-groups';

export const DELI_INGREDIENT_BASELINE = 2;
export const VOLUNTEER_BENCHMARK = { year: 2025, hourlyRate: 36.14, url: 'https://independentsector.org/research/value-of-volunteer-time/' };
export const FOUNDING_YEAR = 2020;
export type YearType = 'calendar' | 'fiscal';

export function easternDay(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
}

function dayAtMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
}

export function addDays(day: string, days: number) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function reportYear(day: string, kind: YearType) {
  const year = Number(day.slice(0, 4));
  return kind === 'fiscal' && day.slice(5) < '07-01' ? year - 1 : year;
}

export function reportPeriod(year: number, kind: YearType, quarter?: number): GroupEventPeriod {
  if (!quarter) return yearPeriod(year, kind);
  const month = (kind === 'fiscal' ? 6 : 0) + (quarter - 1) * 3;
  return { startDay: dayAtMonth(year, month), endDayExclusive: dayAtMonth(year, month + 3) };
}

export function inReport(day: string, period: GroupEventPeriod | null, asOf: string) {
  return day <= asOf && (!period || (day >= period.startDay && day < period.endDayExclusive));
}

export function recordedCollections(collections: SandwichCollection[]) {
  return Array.from(new Map(collections.map(row => [row.id, row])).values()).flatMap(row => {
    const day = toDayKey(row.collectionDate);
    if (!day) return [];
    const date = new Date(day + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return [];
    const group = calculateGroupSandwiches(row);
    return [{
      day,
      week: addDays(day, -((date.getUTCDay() + 2) % 7)),
      group: Number.isFinite(group) ? group : 0,
      individual: Number(row.individualSandwiches) || 0,
    }];
  });
}

export function production(rows: ReturnType<typeof recordedCollections>, period: GroupEventPeriod | null, asOf: string) {
  const summary = { individual: 0, group: 0, weeks: new Set<string>(), rows: 0 };
  rows.forEach(row => {
    if (!inReport(row.day, period, asOf)) return;
    summary.rows++;
    summary.individual += row.individual;
    summary.group += row.group;
    if (row.individual + row.group > 0) summary.weeks.add(row.week);
  });
  const total = summary.individual + summary.group;
  const estimate = estimateVolunteerEngagement({ groupSandwiches: summary.group, individualSandwiches: summary.individual });
  const ingredients = total * DELI_INGREDIENT_BASELINE;
  const labor = calculateVolunteerEconomicValueUsd(estimate.activeVolunteerHours, VOLUNTEER_BENCHMARK.hourlyRate);
  return { ...summary, total, ingredients, labor, combined: ingredients + labor, estimate };
}

const GENERIC_ORGANIZATION_NAMES = new Set(['group', 'groups', 'unnamed groups']);

export function participation(activity: GroupEventActivity[], period: GroupEventPeriod | null, asOf: string) {
  const events = activity.filter(row => inReport(row.day, period, asOf));
  const earlier = new Set(activity.filter(row => period && row.day < period.startDay)
    .map(row => normalizeOrgNameForMatch(row.organization)).filter(Boolean));
  const organizations = new Map<string, { events: number; years: Set<number> }>();
  events.forEach(row => {
    const name = normalizeOrgNameForMatch(row.organization);
    if (!name || GENERIC_ORGANIZATION_NAMES.has(name)) return;
    const entry = organizations.get(name) ?? { events: 0, years: new Set<number>() };
    entry.events++;
    entry.years.add(reportYear(row.day, 'calendar'));
    organizations.set(name, entry);
  });
  // Only collection-backed outputs are comparable as recorded event production.
  const outputs = events.filter(row => row.source !== 'request').map(row => row.sandwiches).sort((a, b) => a - b);
  const middle = Math.floor(outputs.length / 2);
  return {
    events: events.length,
    completed: events.filter(row => row.completed).length,
    recordedOutputs: outputs.length,
    average: outputs.length ? outputs.reduce((a, b) => a + b, 0) / outputs.length : null,
    median: outputs.length ? (outputs[middle] + outputs[Math.floor((outputs.length - 1) / 2)]) / 2 : null,
    organizations: organizations.size,
    repeat: [...organizations.values()].filter(entry => entry.events > 1).length,
    multiyear: [...organizations.values()].filter(entry => entry.years.size > 1).length,
    returning: [...organizations.keys()].filter(name => earlier.has(name)).length,
    fromCollectionsOnly: events.filter(row => row.source === 'collection').length,
  };
}

export function recipientNetwork(recipients: Recipient[], hosts: Host[]) {
  const active = recipients.filter(row => row.status === 'active');
  const hostDirectoryRegions = hosts.filter(row => row.status === 'active');
  const focus = new Map<string, number>();
  function regions(rows: Array<Pick<Recipient, 'latitude' | 'longitude'>>) {
    const counts = new Map<string, number>();
    rows.forEach(row => {
      const region = row.latitude && row.longitude
        ? getRegionFromCoordinates(row.latitude, row.longitude) : 'Not geocoded';
      counts.set(region, (counts.get(region) ?? 0) + 1);
    });
    return counts;
  }

  active.forEach(row => {
    const areas = row.focusAreas?.length ? row.focusAreas : [row.focusArea ?? ''];
    const normalized = new Set(areas.map(area => normalizeFocusArea(area.trim())).filter(Boolean));
    normalized.forEach(area => focus.set(area, (focus.get(area) ?? 0) + 1));
  });

  const weekly = active.filter(row => row.deliveryCadence === 'weekly_priority');
  const ranges = weekly.flatMap(row => {
    const range = sumBreakdownRange(getPlannedSandwichBreakdown(row)) ?? getEstimatedSandwichesRange(row);
    return range && range.min >= 0 && range.max >= range.min ? [range] : [];
  });
  return {
    active: active.length, activeHostDirectoryRegions: hostDirectoryRegions.length, focus,
    recipientRegions: regions(active), hostDirectoryGeography: regions(hostDirectoryRegions),
    weekly: weekly.length, covered: ranges.length,
    minimum: ranges.reduce((sum, range) => sum + range.min, 0),
    upperPlan: ranges.reduce((sum, range) => sum + range.max, 0),
    extras: active.filter(row => row.deliveryCadence === 'when_extras').length,
    unspecified: active.filter(row => !row.deliveryCadence).length,
  };
}
