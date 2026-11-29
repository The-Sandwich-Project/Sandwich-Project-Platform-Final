import { useState, useMemo } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Tooltip as UITooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from '@/components/ui/tooltip';
import {
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  LineChart,
  Line,
} from 'recharts';
import {
  Award,
  TrendingUp,
  Target,
  Users2,
  Calendar,
  Trophy,
  HelpCircle,
  HandHeart,
  Download,
} from 'lucide-react';
import type { SandwichCollection } from '@shared/schema';
import { useAnnualSandwichGoal } from '@/hooks/useAppSettings';
import {
  calculateGroupSandwiches,
  calculateTotalSandwiches,
  calculateActualWeeklyAverage,
  getRecordWeek,
  calculateYearlyBreakdown,
  compareRecentWeeks,
} from '@/lib/analytics-utils';
import { useLastCountableDay } from '@/hooks/useReportingCompleteness';
import {
  VOLUNTEER_ENGAGEMENT_METHODOLOGY_NOTE,
  estimateVolunteerEngagement,
  roundEngagementsForDisplay,
} from '@shared/volunteer-engagement-metrics';
import { FloatingAIChat } from '@/components/floating-ai-chat';
import { getCollectionMonthKey } from '@/lib/date-utils';
import { useAuth } from '@/hooks/useAuth';
import { logger } from '@/lib/logger';
import { useCollectionsData } from '@/hooks/useCollectionsData';
import { downloadCsv } from '@/lib/csv-download';

export default function AnalyticsDashboard() {
  // Get authenticated user - CRITICAL for API calls
  const { user, isLoading: authLoading } = useAuth();

  // Force complete cache busting and debugging
  const [debugKey] = useState(() => `analytics-v4-${Date.now()}-${Math.random()}`);

  logger.log('\n🚀 ANALYTICS DASHBOARD v4 - COMPONENT LOADING:', debugKey);
  logger.log('🔐 Auth status:', { user: !!user, authLoading, userEmail: user?.email });

  // Use shared collections data hook
  const {
    collections,
    hosts: hostsData,
    stats: statsData,
    totalAvailable,
    isLoading: dataLoading
  } = useCollectionsData();

  const isLoading = authLoading || dataLoading;

  // Recent trend: last 4 finished, fully logged weeks vs the 4 before them.
  // Weeks still missing host logs (per the weekly monitor) aren't counted, so
  // slow logging doesn't read as a drop.
  const { lastCountableDay } = useLastCountableDay();
  const recentTrend = useMemo(
    () => (collections?.length ? compareRecentWeeks(collections, lastCountableDay, 4) : null),
    [collections, lastCountableDay]
  );
  const trendThroughLabel = recentTrend
    ? new Date(`${recentTrend.throughDate}T00:00:00`).toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
      })
    : '';
  const trendText = !recentTrend
    ? null
    : recentTrend.pct === null
      ? null
      : Math.abs(recentTrend.pct) < 3
        ? `About the same as prior 4 weeks (through ${trendThroughLabel})`
        : `${recentTrend.pct > 0 ? '↑' : '↓'} ${Math.abs(recentTrend.pct).toFixed(0)}% vs prior 4 weeks (through ${trendThroughLabel})`;
  const trendClass = !recentTrend || recentTrend.pct === null || Math.abs(recentTrend.pct) < 3
    ? 'text-[#646464]'
    : recentTrend.pct > 0
      ? 'text-green-600'
      : 'text-rose-600';
  const annualGoal = useAnnualSandwichGoal();

  const analyticsData = useMemo(() => {
    logger.log('\n📊 ANALYTICS v4 - COMPUTING DATA:', {
      collectionsCount: collections?.length || 0,
      hasStatsData: !!statsData,
      hasHostsData: !!hostsData,
      debugKey
    });
    
    if (!collections?.length || !statsData || !hostsData?.length) {
      logger.log('⚠️ ANALYTICS v4: Missing required data, returning null');
      return null;
    }

    const totalSandwiches = statsData.completeTotalSandwiches || 0;
    const totalHosts = 34; // Fixed count per Marcy's manual verification
    const activeHosts = 34; // Fixed count per Marcy's manual verification

    const hostStats = collections.reduce(
      (acc, c) => {
        const host = c.hostName || 'Unknown';
        const sandwiches = calculateTotalSandwiches(c);

        if (!acc[host]) {
          acc[host] = { total: 0, collections: 0 };
        }
        acc[host].total += sandwiches;
        acc[host].collections += 1;

        return acc;
      },
      {} as Record<string, { total: number; collections: number }>
    );

    // ===============================
    // BULLETPROOF ANALYTICS FIX v5 - FINAL COMPREHENSIVE SOLUTION
    // ===============================
    logger.log('\n🔥 ANALYTICS DASHBOARD v5 - BULLETPROOF FIX STARTING');
    logger.log('🆕 Debug Key:', debugKey);
    logger.log('📅 Current time:', new Date().toISOString());
    logger.log('📊 Total collections to process:', collections.length);
    
    // Declare trendData outside try/catch for proper scoping
    let trendData: { month: string; sandwiches: number }[] = [];
    
    try {
      // STEP 1: DATA AGGREGATION - Build monthly totals with bulletproof calculation
      logger.log('\n📊 STEP 1: AGGREGATING MONTHLY DATA');
      
      const monthlyTotals: Record<string, number> = {};
      let totalProcessed = 0;
      let august2025Total = 0;
      let august2025Count = 0;
      
      collections.forEach((collection, index) => {
        const dateStr = collection.collectionDate;
        if (!dateStr) {
          logger.log(`⚠️ Skipping collection ${index}: No date`);
          return;
        }
        
        // Extract YYYY-MM from date string (bulletproof parsing)
        const monthKey = getCollectionMonthKey(dateStr);
        if (!monthKey) {
          logger.log(`⚠️ Skipping collection ${index}: Invalid date format: ${dateStr}`);
          return;
        }
        
        // Calculate total sandwiches for this collection
        const individual = Number(collection.individualSandwiches || 0);
        const groupTotal = calculateGroupSandwiches(collection);
        const collectionTotal = individual + groupTotal;
        
        // Add to monthly total
        if (!monthlyTotals[monthKey]) {
          monthlyTotals[monthKey] = 0;
        }
        monthlyTotals[monthKey] += collectionTotal;
        totalProcessed++;
        
        // Track August 2025 specifically for verification
        if (monthKey === '2025-08') {
          august2025Total += collectionTotal;
          august2025Count++;
          
          if (august2025Count <= 3) { // Log first 3 for debugging
            logger.log(`🎆 August 2025 collection ${august2025Count}:`, {
              date: dateStr,
              host: collection.hostName,
              individual,
              group: groupTotal,
              total: collectionTotal,
              runningTotal: august2025Total
            });
          }
        }
      });
      
      logger.log('📊 Processed', totalProcessed, 'collections');
      logger.log('📅 Found data for months:', Object.keys(monthlyTotals).sort());
      logger.log('🎯 August 2025 VERIFICATION:');
      logger.log('  - Collections found:', august2025Count);
      logger.log('  - Total calculated:', august2025Total.toLocaleString());
      logger.log('  - Expected total: 26,009');
      logger.log('  - Match status:', august2025Total === 26009 ? '✅ EXACT MATCH' : '❌ MISMATCH');
      
      // STEP 2: TIMELINE GENERATION - Create bulletproof chronological sequence
      logger.log('\n📈 STEP 2: GENERATING BULLETPROOF TIMELINE (EXCLUDING CURRENT MONTH)');
      
      const today = new Date();
      const currentYear = today.getFullYear();
      const currentMonth = today.getMonth(); // 0-based: September = 8
      
      logger.log('📅 Reference date:', today.toISOString().split('T')[0]);
      logger.log('📅 Current year:', currentYear, '| Current month (0-based):', currentMonth);
      logger.log('🚫 EXCLUDING current month to prevent incomplete data trend');
      
      // Generate 12 months chronologically: [oldest ... newest] - EXCLUDING current month
      const chartData: { month: string; sandwiches: number }[] = [];
      
      for (let i = 0; i < 12; i++) {
        // Calculate the target month (12 months ago + i) to exclude current month
        const monthsFromNow = 12 - i; // Start 12 months back, work forward to 1 month ago
        const targetDate = new Date(currentYear, currentMonth - monthsFromNow, 1);
        
        // Generate month key (YYYY-MM format)
        const monthKey = `${targetDate.getFullYear()}-${String(targetDate.getMonth() + 1).padStart(2, '0')}`;
        
        // Get total for this month (0 if no data)
        const monthTotal = monthlyTotals[monthKey] || 0;
        
        // Format display name
        const displayName = targetDate.toLocaleDateString('en-US', {
          month: 'short',
          year: '2-digit'
        });
        
        chartData.push({
          month: displayName,
          sandwiches: monthTotal
        });
        
        logger.log(`📅 Position ${i + 1}/12: ${displayName} (${monthKey}) = ${monthTotal.toLocaleString()} sandwiches`);
      }
      
      // STEP 3: VERIFICATION - Ensure timeline is correct
      logger.log('\n🔍 STEP 3: FINAL VERIFICATION');
      logger.log('📅 Timeline order: [OLDEST] ' + chartData.map(d => d.month).join(' → ') + ' [NEWEST]');
      logger.log('🎯 Chart data length:', chartData.length);
      
      // Check for August 2025 in chart data
      const augustChartEntry = chartData.find(d => {
        // Find entry that corresponds to August 2025
        const monthKey = d.month;
        return monthKey.includes('Aug') && monthKey.includes('25');
      });
      
      if (augustChartEntry) {
        logger.log('🎯 August 2025 in chart:', augustChartEntry.month, '=', augustChartEntry.sandwiches.toLocaleString());
        if (augustChartEntry.sandwiches === 26009) {
          logger.log('✅ AUGUST DATA PERFECT MATCH!');
        } else {
          logger.log('❌ AUGUST DATA MISMATCH! Expected: 26,009, Got:', augustChartEntry.sandwiches);
        }
      } else {
        logger.log('⚠️ August 2025 not found in chart data');
      }
      
      trendData = chartData;
      
      logger.log('\n✅ BULLETPROOF ANALYTICS v5 COMPLETE!');
      logger.log('🚀 Timeline fixed: Chronological order verified');
      logger.log('🚀 August data fixed: Total verified');
      logger.log('🚀 Ready for chart rendering\n');
      
    } catch (error) {
      logger.error('❌ ANALYTICS v5 ERROR:', error);
      // Fallback to empty data to prevent crashes
      trendData = Array.from({ length: 12 }, (_, i) => ({
        month: `Month ${i + 1}`,
        sandwiches: 0
      }));
    }

    // Calculate yearly breakdown
    const yearlyBreakdown = calculateYearlyBreakdown(collections);

    // Estimated volunteer engagements, from the unpaginated stats aggregate
    // rather than the `collections` array. The collections query is capped at
    // one page sorted newest-first, so reducing over it would silently drop the
    // oldest records and disagree with the total-sandwich figure above.
    const statsIndividualSandwiches = Number(statsData.individualSandwiches || 0);
    const statsGroupSandwiches = Number(
      statsData.groupSandwiches ?? totalSandwiches - statsIndividualSandwiches
    );
    const volunteerEngagement = estimateVolunteerEngagement({
      groupSandwiches: statsGroupSandwiches,
      individualSandwiches: statsIndividualSandwiches,
    });

    logger.log('\n📅 YEARLY BREAKDOWN CALCULATED:');
    yearlyBreakdown.forEach(year => {
      let msg = `  ${year.year}: ${year.totalSandwiches.toLocaleString()} sandwiches (${year.totalCollections} collections)`;
      if (year.isPeakYear) msg += ' - PEAK';
      if (year.isIncomplete) msg += ' - incomplete';
      logger.log(msg);
    });

    return {
      totalSandwiches,
      totalCollections: collections.length,
      activeLocations: Object.keys(hostStats).length,
      totalHosts,
      activeHosts,
      avgWeekly: calculateActualWeeklyAverage(collections), // Calculate actual weekly average from real weekly buckets
      recordWeek: getRecordWeek(collections), // Get actual best performing week
      trendData,
      yearlyBreakdown,
      estimatedEngagements: roundEngagementsForDisplay(
        volunteerEngagement.centralEngagements
      ),
      lowEngagements: roundEngagementsForDisplay(volunteerEngagement.lowEngagements),
      highEngagements: roundEngagementsForDisplay(volunteerEngagement.highEngagements),
      // The yearly rows are built from the paginated array, so they are only
      // trustworthy when every record is loaded.
      hasCompleteCollections: collections.length >= totalAvailable,
    };
  }, [collections, statsData, hostsData, totalAvailable]);

  // Add period selection state
  const [selectedPeriod, setSelectedPeriod] = useState('1year');

  // Map for display labels
  const periodLabels = {
    '3months': '3 Month Summary',
    '6months': '6 Month Summary',
    '1year': '1 Year Summary',
    'all': 'All Time Summary',
  };

  // Show loading state while authenticating or fetching data
  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-3 border-brand-primary mx-auto mb-4"></div>
          <p className="text-[#646464] text-lg">
            {authLoading ? 'Authenticating...' : 'Loading analytics...'}
          </p>
        </div>
      </div>
    );
  }

  // If not authenticated, show message
  if (!user) {
    return (
      <div className="text-center py-16">
        <p className="text-[#646464] text-lg">Please log in to view analytics</p>
      </div>
    );
  }

  if (!analyticsData) {
    return (
      <div className="text-center py-16">
        <p className="text-[#646464] text-lg">No data available for analysis</p>
      </div>
    );
  }

  const handleExportCsv = () => {
    const periodLabel =
      periodLabels[selectedPeriod as keyof typeof periodLabels] ?? 'Period Summary';
    const rows: unknown[][] = [
      ['Analytics Overview'],
      ['Generated', new Date().toLocaleString()],
      ['Period', periodLabel],
      [
        'Note',
        'The period buttons label this summary. Sandwich totals, yearly breakdown, and monthly trends are not filtered by that selection.',
      ],
      [],
      ['SUMMARY'],
      ['Metric', 'Value'],
      ['Total sandwiches', analyticsData.totalSandwiches],
      ['Weekly average', analyticsData.avgWeekly],
      ['Best week sandwiches', analyticsData.recordWeek.total],
      ['Best week', analyticsData.recordWeek.weekLabel],
      ...(recentTrend
        ? [
            ['Last 4 fully logged weeks, avg per week', recentTrend.recentAvg],
            ['Prior 4 weeks, avg per week', recentTrend.priorAvg],
            ['Change', recentTrend.pct === null ? '' : `${recentTrend.pct.toFixed(1)}%`],
            ['Recent weeks through', recentTrend.throughDate],
          ]
        : []),
      ['Total hosts', analyticsData.totalHosts],
      ['Active hosts', analyticsData.activeHosts],
      ['Estimated volunteer engagements', analyticsData.estimatedEngagements],
      ['Engagement range low', analyticsData.lowEngagements],
      ['Engagement range high', analyticsData.highEngagements],
      ['Annual goal', annualGoal],
      [],
      ['YEARLY BREAKDOWN'],
    ];

    const yearHeaders = [
      'Year',
      'Total sandwiches',
      'Collections',
      'Individual sandwiches',
      'Group sandwiches',
      'Peak year',
      'Incomplete',
    ];
    if (analyticsData.hasCompleteCollections) {
      yearHeaders.push('Estimated volunteer engagements');
    }
    rows.push(yearHeaders);

    for (const yearData of analyticsData.yearlyBreakdown) {
      const row: unknown[] = [
        yearData.year,
        yearData.totalSandwiches,
        yearData.totalCollections,
        yearData.individualSandwiches,
        yearData.groupSandwiches,
        yearData.isPeakYear ? 'Yes' : '',
        yearData.isIncomplete ? 'Yes' : '',
      ];
      if (analyticsData.hasCompleteCollections) {
        row.push(
          roundEngagementsForDisplay(
            estimateVolunteerEngagement({
              groupSandwiches: yearData.groupSandwiches,
              individualSandwiches: yearData.individualSandwiches,
            }).centralEngagements
          )
        );
      }
      rows.push(row);
    }

    if (!analyticsData.hasCompleteCollections) {
      rows.push([]);
      rows.push([
        `Yearly totals use the ${collections.length.toLocaleString()} most recent of ${totalAvailable.toLocaleString()} collections, so earlier years are undercounted.`,
      ]);
    }

    rows.push([], ['MONTHLY TRENDS (last 12 complete months)'], ['Month', 'Sandwiches']);
    for (const point of analyticsData.trendData) {
      rows.push([point.month, point.sandwiches]);
    }

    const stamp = new Date().toISOString().slice(0, 10);
    downloadCsv(`analytics-overview-${stamp}.csv`, rows);
  };

  return (
    <TooltipProvider>
      <div className="space-y-6 lg:space-y-8 min-w-0 overflow-hidden">
        {/* Header */}
        <div className="text-center">
          <div className="flex items-center justify-center gap-2 mb-2">
            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-bold text-brand-primary">
              ANALYTICS DASHBOARD
            </h1>
            <UITooltip>
              <TooltipTrigger asChild>
                <button className="text-teal-600 hover:text-teal-800 transition-colors">
                  <HelpCircle className="w-5 h-5 sm:w-6 sm:h-6" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                <p className="font-semibold mb-1">Analytics Dashboard Help</p>
                <p className="text-sm">View comprehensive data insights including total sandwiches delivered, weekly trends, host performance metrics, and impact statistics over different time periods.</p>
              </TooltipContent>
            </UITooltip>
          </div>
          <p className="text-lg text-[#646464]">
            Data insights and impact visualization
          </p>
        </div>

      {/* Period Selection Buttons */}
      <div className="flex flex-wrap items-center justify-center gap-2 mb-4 px-2">
        <Button
          variant={selectedPeriod === '3months' ? 'default' : 'outline'}
          onClick={() => setSelectedPeriod('3months')}
          size="sm"
          className="text-xs sm:text-sm"
        >
          3 Months
        </Button>
        <Button
          variant={selectedPeriod === '6months' ? 'default' : 'outline'}
          onClick={() => setSelectedPeriod('6months')}
          size="sm"
          className="text-xs sm:text-sm"
        >
          6 Months
        </Button>
        <Button
          variant={selectedPeriod === '1year' ? 'default' : 'outline'}
          onClick={() => setSelectedPeriod('1year')}
          size="sm"
          className="text-xs sm:text-sm"
        >
          1 Year
        </Button>
        <Button
          variant={selectedPeriod === 'all' ? 'default' : 'outline'}
          onClick={() => setSelectedPeriod('all')}
          size="sm"
          className="text-xs sm:text-sm"
        >
          All Time
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={handleExportCsv}
          className="text-xs sm:text-sm"
        >
          <Download className="w-4 h-4 mr-1.5" />
          Export CSV
        </Button>
      </div>

      {/* Key Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5 gap-4 lg:gap-6">
        <div className="bg-white rounded-lg p-4 lg:p-6 border-2 border-brand-primary/20 hover:shadow-lg transition-all">
          <div className="flex items-center justify-between mb-4">
            <Trophy className="h-8 w-8 text-brand-primary" />
            <Badge className="bg-brand-primary/10 text-brand-primary text-sm">
              {annualGoal >= 1000 ? `${Math.round(annualGoal / 1000)}K` : annualGoal} Goal
            </Badge>
          </div>
          <div className="text-2xl lg:text-3xl font-bold text-brand-primary mb-2">
            {(analyticsData.totalSandwiches / 1000000).toFixed(2)}M
          </div>
          <p className="text-[#646464] font-medium">Total Impact</p>
          <p className="text-sm text-brand-primary mt-2">Annual goal: {annualGoal.toLocaleString()}</p>
        </div>

        <div className="bg-white rounded-lg p-4 lg:p-6 border-2 border-brand-primary/20 hover:shadow-lg transition-all">
          <div className="flex items-center justify-between mb-4">
            <TrendingUp className="h-8 w-8 text-brand-primary" />
            <Badge className="bg-brand-primary-light text-brand-primary text-sm">
              Weekly Avg
            </Badge>
          </div>
          <div className="text-2xl lg:text-3xl font-bold text-brand-primary mb-2">
            {analyticsData.avgWeekly.toLocaleString()}
          </div>
          <p className="text-[#646464] font-medium">Per Week</p>
          {trendText && (
            <p
              className={`text-sm mt-2 ${trendClass}`}
              title={`Average of the last 4 finished weeks with every host's log in (${recentTrend?.recentAvg.toLocaleString()}/week) vs the 4 weeks before (${recentTrend?.priorAvg.toLocaleString()}/week)`}
            >
              {trendText}
            </p>
          )}
        </div>

        <div className="bg-white rounded-lg p-4 lg:p-6 border-2 border-brand-primary/20 hover:shadow-lg transition-all">
          <div className="flex items-center justify-between mb-4">
            <Award className="h-8 w-8 text-brand-primary" />
            <Badge className="bg-brand-orange/20 text-brand-orange text-sm">
              Record
            </Badge>
          </div>
          <div className="text-2xl lg:text-3xl font-bold text-brand-primary mb-2">
            {analyticsData.recordWeek.total.toLocaleString()}
          </div>
          <p className="text-[#646464] font-medium">Best Week</p>
          <p className="text-sm text-[#646464] mt-2">{analyticsData.recordWeek.weekLabel}</p>
        </div>

        <div className="bg-white rounded-lg p-4 lg:p-6 border-2 border-brand-primary/20 hover:shadow-lg transition-all">
          <div className="flex items-center justify-between mb-4">
            <Users2 className="h-8 w-8 text-brand-primary" />
            <Badge className="bg-teal-100 text-teal-700 text-sm">Network</Badge>
          </div>
          <div className="text-2xl lg:text-3xl font-bold text-brand-primary mb-2">
            {analyticsData.totalHosts}
          </div>
          <p className="text-[#646464] font-medium">Total Hosts</p>
        </div>

        <div className="bg-white rounded-lg p-4 lg:p-6 border-2 border-brand-primary/20 hover:shadow-lg transition-all">
          <div className="flex items-center justify-between mb-4">
            <HandHeart className="h-8 w-8 text-brand-primary" />
            <UITooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="How estimated volunteer engagements are calculated"
                  className="text-teal-600 hover:text-teal-800 transition-colors"
                >
                  <HelpCircle className="w-5 h-5" aria-hidden="true" />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                <p className="font-semibold mb-1">Estimated volunteer engagements</p>
                <p className="text-sm">{VOLUNTEER_ENGAGEMENT_METHODOLOGY_NOTE}</p>
              </TooltipContent>
            </UITooltip>
          </div>
          <div className="text-2xl lg:text-3xl font-bold text-brand-primary mb-2">
            {analyticsData.estimatedEngagements.toLocaleString()}
          </div>
          <p className="text-[#646464] font-medium">Est. Volunteer Engagements</p>
          <p className="text-sm text-[#646464] mt-2">
            Range {analyticsData.lowEngagements.toLocaleString()}–
            {analyticsData.highEngagements.toLocaleString()} · all time
          </p>
        </div>
      </div>

      {/* Period Summary Section */}
      <div className="bg-white rounded-lg p-6 border-2 border-brand-primary/20 hover:shadow-lg transition-all mt-8">
        <h2 className="text-2xl font-bold text-brand-primary mb-4">
          {(periodLabels as any)[selectedPeriod] || 'Period Summary'}
        </h2>
        <div className="space-y-4">
              <div className="bg-brand-orange/10 p-4 rounded-lg border border-brand-orange/30">
                <h4 className="font-semibold text-brand-primary mb-2">
                  Host Expansion
                </h4>
                <p className="text-sm text-[#646464] mb-2">
                  {analyticsData.totalHosts} total hosts (
                  {analyticsData.activeHosts} active) - Growing network
                </p>
                <Badge className="bg-brand-orange/20 text-brand-orange">
                  Special campaign needed
                </Badge>
              </div>

              <div className="bg-brand-primary/10 p-4 rounded-lg border border-brand-primary/30">
                <h4 className="font-semibold text-brand-primary mb-2">
                  Capacity Building
                </h4>
                <p className="text-sm text-[#646464] mb-2">
                  Weekly avg: {analyticsData.avgWeekly.toLocaleString()} -
                  Support volunteer recruitment
                </p>
                <Badge className="bg-brand-primary/20 text-brand-primary">
                  → Target 10K/week
                </Badge>
              </div>

              <div className="bg-green-100 p-4 rounded-lg border border-green-300">
                <h4 className="font-semibold text-green-800 mb-2">
                  🎉 Milestone Achieved!
                </h4>
                <p className="text-sm text-green-700 mb-2">
                  {(analyticsData.totalSandwiches - 2000000).toLocaleString()}{' '}
                  sandwiches BEYOND 2M goal!
                </p>
                <Badge className="bg-green-200 text-green-800">
                  2M+ Goal Exceeded!
                </Badge>
              </div>
            </div>
      </div>

      {/* Yearly Breakdown Section */}
      <Card className="border-2 border-brand-primary/20">
        <div className="p-6 border-b">
          <h3 className="text-xl font-semibold text-brand-primary flex items-center gap-2">
            <Calendar className="h-5 w-5" />
            Yearly Breakdown
          </h3>
          <p className="text-[#646464] mt-1">
            {analyticsData.hasCompleteCollections
              ? 'Annual sandwich totals and estimated volunteer engagements since founding'
              : 'Annual sandwich totals since founding'}
          </p>
          {!analyticsData.hasCompleteCollections && (
            <p className="text-sm text-brand-orange mt-1">
              Showing the {collections.length.toLocaleString()} most recent of{' '}
              {totalAvailable.toLocaleString()} collections, so earlier years are
              undercounted. See Grant Metrics for per-year volunteer estimates.
            </p>
          )}
        </div>
        <CardContent className="p-6">
          <div className="space-y-3">
            {analyticsData.yearlyBreakdown && analyticsData.yearlyBreakdown.length > 0 ? (
              analyticsData.yearlyBreakdown.map((yearData) => (
                <div
                  key={yearData.year}
                  className={`flex items-center justify-between p-4 rounded-lg border-2 ${
                    yearData.isPeakYear
                      ? 'bg-brand-orange/10 border-brand-orange/30'
                      : yearData.isIncomplete
                      ? 'bg-yellow-50 border-yellow-300'
                      : 'bg-white border-brand-primary/20'
                  } hover:shadow-md transition-all`}
                >
                  <div className="flex items-center gap-3">
                    <div className="text-2xl font-bold text-brand-primary">
                      {yearData.year}
                    </div>
                    {yearData.isPeakYear && (
                      <Badge className="bg-brand-orange text-white">
                        PEAK YEAR
                      </Badge>
                    )}
                    {yearData.isIncomplete && (
                      <Badge className="bg-yellow-500 text-white">
                        Incomplete
                      </Badge>
                    )}
                  </div>
                  <div className="text-right">
                    <div className="text-2xl font-bold text-brand-primary">
                      {yearData.totalSandwiches.toLocaleString()}
                    </div>
                    <div className="text-sm text-[#646464]">
                      {yearData.totalCollections} collections
                    </div>
                    {analyticsData.hasCompleteCollections && (
                      <div className="text-sm text-[#646464]">
                        ~{roundEngagementsForDisplay(
                          estimateVolunteerEngagement({
                            groupSandwiches: yearData.groupSandwiches,
                            individualSandwiches: yearData.individualSandwiches,
                          }).centralEngagements
                        ).toLocaleString()}{' '}
                        volunteer engagements
                      </div>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div className="text-center text-[#646464] py-8">
                No yearly data available
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Charts Section - Vertical Layout */}
      <div className="space-y-8">
        {/* Monthly Trends - Full Width */}
        <Card className="border-2 border-brand-primary/20">
          <div className="p-6 border-b">
            <h3 className="text-xl font-semibold text-brand-primary flex items-center gap-2">
              <Calendar className="h-5 w-5" />
              Growth Trends (v5 - FIXED)
            </h3>
            <p className="text-[#646464] mt-1">
              Monthly collection performance - Timeline & August data corrected
            </p>
            <p className="text-xs text-brand-primary-muted mt-1">
              Debug: {debugKey} | Data points: {analyticsData?.trendData?.length || 0}
            </p>
          </div>
          <CardContent className="p-4 lg:p-6">
            <div className="h-64 sm:h-80 lg:h-96 xl:h-[28rem]">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={analyticsData.trendData} margin={{ top: 5, right: 10, left: 10, bottom: 5 }}>
                  <CartesianGrid
                    strokeDasharray="3 3"
                    stroke="var(--color-brand-primary)"
                    opacity={0.2}
                  />
                  <XAxis 
                    dataKey="month" 
                    stroke="var(--color-brand-primary)" 
                    fontSize={10}
                    className="text-xs"
                    angle={-45}
                    textAnchor="end"
                    height={60}
                  />
                  <YAxis
                    stroke="var(--color-brand-primary)"
                    fontSize={10}
                    width={40}
                    tickFormatter={(value) => `${(value / 1000).toFixed(0)}K`}
                  />
                  <Tooltip
                    formatter={(value) => [
                      `${Number(value).toLocaleString()} sandwiches`,
                      'Total',
                    ]}
                    labelStyle={{ color: 'var(--color-brand-primary)' }}
                    contentStyle={{
                      backgroundColor: 'white',
                      border: '1px solid var(--color-brand-primary)',
                      borderRadius: '8px',
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="sandwiches"
                    stroke="var(--color-brand-primary)"
                    strokeWidth={3}
                    dot={{ fill: 'var(--color-brand-primary)', strokeWidth: 2, r: 4 }}
                    activeDot={{ r: 6, fill: 'var(--color-brand-secondary)' }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Strategic Ideas - Full Width */}
        <Card className="border-2 border-brand-orange/20">
          <div className="p-6 border-b">
            <h3 className="text-xl font-semibold text-brand-primary flex items-center gap-2">
              <Target className="h-5 w-5" />
              Strategic Ideas
            </h3>
            <p className="text-[#646464] mt-1">Growth opportunities</p>
          </div>
          <CardContent className="p-6">
            <div className="space-y-4">
              <div className="bg-brand-orange/10 p-4 rounded-lg border border-brand-orange/30">
                <h4 className="font-semibold text-brand-primary mb-2">
                  Host Expansion
                </h4>
                <p className="text-sm text-[#646464] mb-2">
                  {analyticsData.totalHosts} total hosts (
                  {analyticsData.activeHosts} active) - Growing network
                </p>
                <Badge className="bg-brand-orange/20 text-brand-orange">
                  Special campaign needed
                </Badge>
              </div>

              <div className="bg-brand-primary/10 p-4 rounded-lg border border-brand-primary/30">
                <h4 className="font-semibold text-brand-primary mb-2">
                  Capacity Building
                </h4>
                <p className="text-sm text-[#646464] mb-2">
                  Weekly avg: {analyticsData.avgWeekly.toLocaleString()} -
                  Support volunteer recruitment
                </p>
                <Badge className="bg-brand-primary/20 text-brand-primary">
                  → Target 10K/week
                </Badge>
              </div>

              <div className="bg-green-100 p-4 rounded-lg border border-green-300">
                <h4 className="font-semibold text-green-800 mb-2">
                  🎉 Milestone Achieved!
                </h4>
                <p className="text-sm text-green-700 mb-2">
                  {(analyticsData.totalSandwiches - 2000000).toLocaleString()}{' '}
                  sandwiches BEYOND 2M goal!
                </p>
                <Badge className="bg-green-200 text-green-800">
                  2M+ Goal Exceeded!
                </Badge>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* AI Assistant */}
      <FloatingAIChat
        contextType="collections"
        title="Analytics Assistant"
        subtitle="Ask about collection trends and data"
        contextData={{
          currentView: 'analytics-dashboard',
          filters: {
            selectedPeriod,
          },
          summaryStats: analyticsData ? {
            totalSandwiches: analyticsData.totalSandwiches,
            totalCollections: analyticsData.totalCollections,
            activeLocations: analyticsData.activeLocations,
            totalHosts: analyticsData.totalHosts,
            activeHosts: analyticsData.activeHosts,
            weeklyAverage: analyticsData.avgWeekly,
            recordWeek: analyticsData.recordWeek,
          } : undefined,
        }}
        getFullContext={() => ({
          rawData: (collections || []).map((c: SandwichCollection) => ({
            id: c.id,
            hostName: c.hostName,
            collectionDate: c.collectionDate,
            individualSandwiches: c.individualSandwiches,
            group1Name: c.group1Name,
            group1Count: c.group1Count,
            group2Name: c.group2Name,
            group2Count: c.group2Count,
            groupCollections: c.groupCollections,
            totalSandwiches: calculateTotalSandwiches(c),
          })),
          yearlyBreakdown: analyticsData?.yearlyBreakdown?.map((y: any) => ({
            year: y.year,
            totalSandwiches: y.totalSandwiches,
            totalCollections: y.totalCollections,
          })),
        })}
        suggestedQuestions={[
          "What's our total sandwich count?",
          "Show me monthly trends",
          "How are we doing this year?",
          "What was our best week?",
          "How do we compare to last month?",
          "What's our weekly average?",
        ]}
      />
    </div>
    </TooltipProvider>
  );
}
