import { useQuery, type UseQueryOptions } from '@tanstack/react-query';
import type { SandwichCollection, Host } from '@shared/schema';

/**
 * Shared hook for fetching collections data across analytics components.
 * Eliminates duplicate data fetching and provides consistent caching.
 */

export interface CollectionsStats {
  totalSandwiches?: number;
  completeTotalSandwiches?: number;
  totalHosts?: number;
  uniqueGroups?: number;
  [key: string]: any;
}

export interface HybridStats {
  total: number;
  byYear?: Record<string, { sandwiches: number; records: number }>;
  [key: string]: any;
}

export interface UseCollectionsDataResult {
  // Raw data
  collections: SandwichCollection[];
  hosts: Host[];
  stats: CollectionsStats | null;
  hybridStats: HybridStats | null;
  /** Total non-deleted collections; `collections` now always holds all of them. */
  totalAvailable: number;

  // Loading states
  isLoading: boolean;
  isCollectionsLoading: boolean;
  isHostsLoading: boolean;
  isStatsLoading: boolean;
  isHybridStatsLoading: boolean;

  // Error states
  error: Error | null;
  collectionsError: Error | null;
  hostsError: Error | null;

  // Refetch functions
  refetchCollections: () => void;
  refetchAll: () => void;
}

export interface AnalyticsCollectionsResponse {
  collections: SandwichCollection[];
  pagination: { total: number };
}

/**
 * Every non-deleted collection, trimmed to the fields analytics read (date,
 * host, individual counts and types, group entries). Rows are typed as
 * SandwichCollection but leave out who entered them, timestamps and the event
 * link. Sorted newest collection date first.
 *
 * Analytics, the dashboard overview and grant metrics share this one query, so switching tabs doesn't
 * download the table again. The key sits under ['/api/sandwich-collections']
 * so the invalidations collection edits already do refresh it.
 */
export const ANALYTICS_COLLECTIONS_QUERY_KEY = ['/api/sandwich-collections', 'analytics-rows'] as const;

export function useAnalyticsCollections(
  options: Pick<
    UseQueryOptions<AnalyticsCollectionsResponse>,
    'enabled' | 'staleTime' | 'refetchOnWindowFocus' | 'refetchOnMount'
  > = {}
) {
  return useQuery<AnalyticsCollectionsResponse>({
    queryKey: ANALYTICS_COLLECTIONS_QUERY_KEY,
    queryFn: async () => {
      const response = await fetch('/api/sandwich-collections/analytics-rows', {
        credentials: 'include',
      });
      if (!response.ok) throw new Error('Failed to fetch collections');
      return response.json();
    },
    staleTime: 2 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
    ...options,
  });
}

export function useCollectionsData(): UseCollectionsDataResult {
  // Fetch sandwich collections data
  const {
    data: collectionsData,
    isLoading: isCollectionsLoading,
    error: collectionsError,
    refetch: refetchCollections,
  } = useAnalyticsCollections();

  // HYBRID STATS DISABLED - using collection log as sole source of truth
  // To reactivate, uncomment this block and re-enable hybridStats references below
  // const {
  //   data: hybridStats,
  //   isLoading: isHybridStatsLoading,
  // } = useQuery<HybridStats>({
  //   queryKey: ['/api/sandwich-collections/hybrid-stats'],
  //   staleTime: 2 * 60 * 1000,
  //   refetchOnMount: true,
  //   refetchInterval: 5 * 60 * 1000,
  // });
  const hybridStats = null;
  const isHybridStatsLoading = false;

  // Fetch collection stats
  const {
    data: stats,
    isLoading: isStatsLoading,
  } = useQuery<CollectionsStats>({
    queryKey: ['/api/sandwich-collections/stats'],
    staleTime: 30 * 1000, // 30 seconds for stats
    refetchOnMount: true,
    refetchInterval: 2 * 60 * 1000,
  });

  // Fetch hosts data
  const {
    data: hosts = [],
    isLoading: isHostsLoading,
    error: hostsError,
  } = useQuery<Host[]>({
    queryKey: ['/api/hosts'],
    staleTime: 5 * 60 * 1000,
    refetchOnMount: true,
    refetchInterval: 10 * 60 * 1000,
  });

  const collections = collectionsData?.collections || [];
  const totalAvailable = collectionsData?.pagination?.total ?? collections.length;
  const isLoading = isCollectionsLoading || isHostsLoading || isStatsLoading || isHybridStatsLoading;
  const error = collectionsError || hostsError || null;

  const refetchAll = () => {
    refetchCollections();
  };

  return {
    collections,
    hosts,
    stats: stats || null,
    hybridStats: hybridStats || null,
    totalAvailable,
    isLoading,
    isCollectionsLoading,
    isHostsLoading,
    isStatsLoading,
    isHybridStatsLoading,
    error,
    collectionsError: collectionsError as Error | null,
    hostsError: hostsError as Error | null,
    refetchCollections,
    refetchAll,
  };
}
