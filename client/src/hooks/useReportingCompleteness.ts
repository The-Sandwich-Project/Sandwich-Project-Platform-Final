import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiRequest } from '@/lib/queryClient';
import {
  assessReportingCompleteness,
  lastCountableDay,
  type GridWeek,
  type ReportingCompleteness,
} from '@/lib/reporting-completeness';

/**
 * Weeks of weekly-monitoring history to load: up to ~5 recent weeks being
 * checked plus ~15 settled weeks to learn how often each host logs.
 */
const GRID_WEEKS = 20;

/**
 * Which host logs are still missing from the recent part of a period, and
 * roughly how many sandwiches they'd add. Returns null while loading, or if
 * the monitoring data can't be loaded (the page still works without it).
 */
export function useReportingCompleteness(
  periodStart: Date,
  periodEnd: Date
): ReportingCompleteness | null {
  const { data } = useQuery<{ weeks: GridWeek[] }>({
    queryKey: ['/api/monitoring/grid-report', GRID_WEEKS],
    queryFn: () => apiRequest('GET', `/api/monitoring/grid-report/${GRID_WEEKS}`),
    staleTime: 5 * 60 * 1000,
  });

  const startMs = periodStart.getTime();
  const endMs = periodEnd.getTime();

  return useMemo(() => {
    // Older server builds don't send startStr; skip rather than guess.
    if (!data?.weeks?.length || !data.weeks[0].startStr) return null;
    return assessReportingCompleteness({
      weeks: data.weeks,
      periodStart: new Date(startMs),
      periodEnd: new Date(endMs),
      today: new Date(),
    });
  }, [data, startMs, endMs]);
}

/**
 * For weekly charts and averages: the last day a week may end on to be
 * counted (see lastCountableDay), plus the completeness behind it.
 * Until the monitor data loads this is just yesterday, so unfinished weeks
 * are always left out.
 */
export function useLastCountableDay(): {
  lastCountableDay: string;
  completeness: ReportingCompleteness | null;
} {
  // Any start before the recent window works: only recent weeks are checked.
  const [start, end] = useMemo(() => {
    const t = new Date();
    return [
      new Date(t.getFullYear() - 1, t.getMonth(), t.getDate()),
      new Date(t.getFullYear(), t.getMonth(), t.getDate(), 23, 59, 59, 999),
    ];
  }, []);
  const completeness = useReportingCompleteness(start, end);
  return {
    lastCountableDay: lastCountableDay(completeness?.completeThrough ?? null, new Date()),
    completeness,
  };
}
