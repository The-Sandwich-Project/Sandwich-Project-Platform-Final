import { useState, useEffect, useMemo, type ReactNode } from 'react';
import { useQuery, useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { addDays, format, parseISO } from 'date-fns';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { apiRequest, queryClient } from '@/lib/queryClient';
import {
  canDeleteWorkLog,
  canEditWorkLog,
  isWorkLogLocked,
} from '@shared/auth-utils';
import type { UserForPermissions } from '@shared/types';
import { useActivityTracker } from '@/hooks/useActivityTracker';
import {
  useResourcePermissions,
  usePermissions,
} from '@/hooks/useResourcePermissions';
import { PageBreadcrumbs } from '@/components/page-breadcrumbs';
import { useToast } from '@/hooks/use-toast';
import type { WorkLog } from '@shared/schema';
import { APP_TIMEZONE } from '@/lib/date-utils';
import { formatDateTimeInAppTz } from '@shared/date-utils';
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion';
import { formatWorkMinutes, workLogDate } from '@/lib/work-log-summary';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { PayRunsPanel } from '@/components/work-log/PayRunsPanel';
import { PayStatusBadge } from '@/components/work-log/pay-status';
import {
  logPayStatus,
  periodContaining,
  type PayPeriod,
  type PaySchedule,
} from '@shared/work-log-pay';

/**
 * After any change to work logs: refresh the log list and the Pay Runs tab
 * (a draft's review and totals must show the hours as they are now).
 */
function invalidateWorkLogs() {
  queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
  queryClient.invalidateQueries({ queryKey: ['/api/work-log-pay'] });
}

type Report = {
  totals: { week: number; month: number; all: number; outstanding: number };
  anyInPayRuns: boolean;
  currentPayPeriod?: PayPeriod;
  dueThrough?: string;
  paySchedule?: PaySchedule;
  currentWeek: string;
  groups: { key: string; minutes: number; count: number }[];
  nextWeek: string | null;
};

type EntryCursor = { date: string; id: number } | null;

/** A log as the week endpoint returns it: with the day it was paid out on. */
type WeekLog = WorkLog & {
  payBatchStatus?: string | null;
  payday?: string | null;
  payLineStatus?: string | null;
  paidOn?: string | null;
  initiatedOn?: string | null;
};

function WeekEntries({
  week,
  personId,
  renderLog,
}: {
  week: string;
  personId: string | null;
  renderLog: (log: WeekLog) => ReactNode;
}) {
  const query = useInfiniteQuery({
    queryKey: ['/api/work-logs', 'week', week, personId],
    initialPageParam: null as EntryCursor,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ week });
      if (personId) params.set('userId', personId);
      if (pageParam) {
        params.set('beforeDate', pageParam.date);
        params.set('beforeId', String(pageParam.id));
      }
      return (await apiRequest('GET', `/api/work-logs?${params}`)) as {
        data: WeekLog[];
        nextCursor: EntryCursor;
      };
    },
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    staleTime: 2 * 60 * 1000,
  });
  if (query.isLoading)
    return <div className="text-gray-500 py-4">Loading entries...</div>;
  return (
    <>
      {query.data?.pages.flatMap((page) => page.data).map(renderLog)}
      {query.error && (
        <div className="text-red-600" role="alert">
          {query.error.message}
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              query.hasNextPage ? query.fetchNextPage() : query.refetch()
            }
          >
            Retry
          </Button>
        </div>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          size="sm"
          disabled={query.isFetchingNextPage}
          onClick={() => query.fetchNextPage()}
        >
          {query.isFetchingNextPage ? 'Loading...' : 'Load More Entries'}
        </Button>
      )}
    </>
  );
}

function formatElapsed(totalSeconds: number) {
  const safeSeconds = Math.max(0, totalSeconds);
  const hh = Math.floor(safeSeconds / 3600);
  const mm = Math.floor((safeSeconds % 3600) / 60);
  const ss = safeSeconds % 60;
  return [hh, mm, ss].map((part) => String(part).padStart(2, '0')).join(':');
}

function todayDateInputValue() {
  return new Date().toLocaleDateString('en-CA', { timeZone: APP_TIMEZONE });
}

function toDateInputValue(value: string | Date | null | undefined) {
  if (!value) return todayDateInputValue();
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return todayDateInputValue();
  return parsed.toLocaleDateString('en-CA', { timeZone: APP_TIMEZONE });
}

const PAGE_PERMISSIONS = [
  'WORK_LOGS_EDIT_ALL',
  'WORK_LOGS_DELETE_ALL',
  'WORK_LOGS_VIEW_ALL',
  'WORK_LOGS_TIMESHEETS',
  'WORK_LOGS_CONFIRM_PAYMENTS',
];

export default function WorkLogPage() {
  const { user } = useAuth();
  const { trackView, trackUpdate } = useActivityTracker();
  const { toast } = useToast();
  const permissionUser = user as UserForPermissions | undefined;

  useEffect(() => {
    trackView(
      'Work Log',
      'Work Log',
      'Work Log Page',
      'User accessed work log page'
    );
  }, [trackView]);

  // Simplified permissions: CREATE_WORK_LOGS automatically includes edit/delete own permissions
  const { canAdd, canView, canEdit, canDelete } =
    useResourcePermissions('WORK_LOGS');
  const {
    WORK_LOGS_EDIT_ALL: canEditAllLogs,
    WORK_LOGS_DELETE_ALL: canDeleteAllLogs,
    WORK_LOGS_VIEW_ALL: canSeeEveryone,
    WORK_LOGS_TIMESHEETS: canManageTimesheets,
    WORK_LOGS_CONFIRM_PAYMENTS: canConfirmPayments,
  } = usePermissions(PAGE_PERMISSIONS);
  const showPayRuns =
    canManageTimesheets || canConfirmPayments || (user as any)?.role === 'super_admin';
  // Payroll staff can log hours for someone who doesn't use the app
  const [logForUserId, setLogForUserId] = useState<string | null>(null);
  const { data: allUsersResponse } = useQuery({
    queryKey: ['/api/work-logs/people', 'all'],
    queryFn: async () =>
      (await apiRequest('GET', '/api/work-logs/people?all=true')) as {
        people: { userId: string; name: string }[];
      },
    enabled: !!user && canManageTimesheets,
    staleTime: 5 * 60 * 1000,
  });
  const isAdminRole =
    (user as any)?.role === 'admin' || (user as any)?.role === 'super_admin';
  // Can switch the list to one person's logs (Christine checking someone's hours)
  const canPickPerson = canSeeEveryone || canManageTimesheets || isAdminRole;
  const [tab, setTab] = useState<'log' | 'pay'>('log');
  const [personId, setPersonId] = useState<string | null>(null);

  const { data: peopleResponse } = useQuery({
    queryKey: ['/api/work-logs/people'],
    queryFn: async () =>
      (await apiRequest('GET', '/api/work-logs/people')) as {
        people: { userId: string; name: string }[];
      },
    enabled: !!user && canPickPerson,
    staleTime: 5 * 60 * 1000,
  });
  const people = peopleResponse?.people ?? [];
  const selectedPersonName = people.find((p) => p.userId === personId)?.name;

  // Payroll staff can log hours (for others) even without WORK_LOGS_ADD
  const canCreateLogs = canAdd || canManageTimesheets;
  const canEditOwnLogs = canAdd; // Automatically included
  const canDeleteOwnLogs = canAdd; // Automatically included
  const canViewAllLogs = canView;
  const [description, setDescription] = useState('');
  const [hours, setHours] = useState(0);
  const [minutes, setMinutes] = useState(0);
  const [workDate, setWorkDate] = useState(todayDateInputValue);
  const [editingLog, setEditingLog] = useState<WorkLog | null>(null);
  const [editDescription, setEditDescription] = useState('');
  const [editHours, setEditHours] = useState(0);
  const [editMinutes, setEditMinutes] = useState(0);
  const [editWorkDate, setEditWorkDate] = useState(todayDateInputValue);

  const {
    data: logsResponse,
    refetch,
    isLoading,
    error,
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    queryKey: ['/api/work-logs', 'summary', todayDateInputValue(), personId],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ summary: 'true' });
      if (personId) params.set('userId', personId);
      if (pageParam) params.set('beforeWeek', pageParam);
      return (await apiRequest('GET', `/api/work-logs?${params}`)) as Report;
    },
    getNextPageParam: (page) => page.nextWeek ?? undefined,
    enabled: !!user, // Only fetch when user is authenticated
    staleTime: 2 * 60 * 1000, // 2 minutes - work logs need reasonable freshness for collaborative updates
    refetchOnWindowFocus: true, // Refetch when user returns to see updates from other team members
  });

  const summary = useMemo(
    () => ({
      totals: logsResponse?.pages[0].totals || {
        week: 0,
        month: 0,
        all: 0,
        outstanding: 0,
      },
      anyInPayRuns: logsResponse?.pages[0].anyInPayRuns ?? false,
      currentPayPeriod: logsResponse?.pages[0].currentPayPeriod,
      dueThrough: logsResponse?.pages[0].dueThrough,
      paySchedule: logsResponse?.pages[0].paySchedule,
      currentWeek: logsResponse?.pages[0].currentWeek || '',
      groups: logsResponse?.pages.flatMap((page) => page.groups) || [],
    }),
    [logsResponse]
  );

  const createLog = useMutation({
    mutationFn: async () => {
      const data = await apiRequest('POST', '/api/work-logs', {
        ...(logForUserId && logForUserId !== (user as any)?.id
          ? { userId: logForUserId }
          : {}),
        description: description || 'Work logged',
        hours,
        minutes,
        workDate: workDate + 'T12:00:00', // Add time component WITHOUT 'Z' to avoid timezone shift
      });
      return data;
    },
    onSuccess: () => {
      setDescription('');
      setHours(0);
      setMinutes(0);
      setWorkDate(todayDateInputValue());
      invalidateWorkLogs();
      refetch(); // Force refetch to update the list immediately
    },
  });

  const updateLog = useMutation({
    mutationFn: async () => {
      if (!editingLog?.id) {
        throw new Error('No work log selected');
      }
      return apiRequest('PUT', `/api/work-logs/${editingLog.id}`, {
        description: editDescription || 'Work logged',
        hours: editHours,
        minutes: editMinutes,
        workDate: editWorkDate + 'T12:00:00',
      });
    },
    onSuccess: () => {
      const editedId = editingLog?.id;
      setEditingLog(null);
      setEditDescription('');
      setEditHours(0);
      setEditMinutes(0);
      setEditWorkDate(todayDateInputValue());
      invalidateWorkLogs();
      refetch();
      toast({
        title: 'Work log updated',
        description: 'Your changes have been saved.',
      });
      if (editedId) {
        trackUpdate(
          'Work Log Entry',
          'Work Log',
          'Time Tracking',
          String(editedId)
        );
      }
    },
    onError: (err: any) => {
      toast({
        title: 'Could not update work log',
        description: err?.message || 'Please try again.',
        variant: 'destructive',
      });
    },
  });

  const closeEditDialog = () => {
    if (updateLog.isPending) return;
    setEditingLog(null);
    updateLog.reset();
  };

  const openEditDialog = (log: WorkLog) => {
    if (updateLog.isPending) return;
    setEditingLog(log);
    setEditDescription(log.description || '');
    setEditHours(log.hours || 0);
    setEditMinutes(log.minutes || 0);
    setEditWorkDate(toDateInputValue(log.workDate || log.createdAt));
    updateLog.reset();
  };

  const deleteLog = useMutation({
    mutationFn: async (id: number) => {
      const data = await apiRequest('DELETE', `/api/work-logs/${id}`);
      return data;
    },
    onSuccess: () => {
      invalidateWorkLogs();
      refetch(); // Force refetch to update the list immediately
    },
    onError: (err: any) => {
      toast({
        title: 'Could not remove work log',
        description: err?.message || 'Please try again.',
        variant: 'destructive',
      });
    },
  });

  // --- Start work / stop work stopwatch ---
  const { data: timerResponse } = useQuery({
    queryKey: ['/api/work-logs/timer'],
    queryFn: async () => apiRequest('GET', '/api/work-logs/timer'),
    // The timer routes need WORK_LOGS_ADD; payroll-only staff log by hand.
    enabled: !!user && !!canAdd,
    // The timer lives on the server so it survives reloads and follows the user
    // between devices; refetch on focus so a stale tab doesn't show a dead timer.
    refetchOnWindowFocus: true,
  });
  const activeTimer = timerResponse?.timer ?? null;

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [timerDescription, setTimerDescription] = useState('');

  useEffect(() => {
    if (!activeTimer?.startedAt) {
      setElapsedSeconds(0);
      return;
    }
    const startedAtMs = new Date(activeTimer.startedAt).getTime();
    const tick = () =>
      setElapsedSeconds(
        Math.max(0, Math.round((Date.now() - startedAtMs) / 1000))
      );
    tick();
    const interval = setInterval(tick, 1000);
    return () => clearInterval(interval);
  }, [activeTimer?.startedAt]);

  const invalidateTimer = () =>
    queryClient.invalidateQueries({ queryKey: ['/api/work-logs/timer'] });

  const startTimer = useMutation({
    mutationFn: async () =>
      apiRequest('POST', '/api/work-logs/timer/start', {
        description: timerDescription || undefined,
      }),
    onSuccess: () => {
      invalidateTimer();
      toast({
        title: 'Timer started',
        description:
          'Your time is being tracked. Click "Stop Work" when you finish.',
      });
    },
    onError: (err: any) => {
      invalidateTimer();
      toast({
        title: 'Could not start the timer',
        description: err?.message || 'Please try again.',
        variant: 'destructive',
      });
    },
  });

  const stopTimer = useMutation({
    mutationFn: async () =>
      apiRequest('POST', '/api/work-logs/timer/stop', {
        description: timerDescription || undefined,
      }),
    onSuccess: (result: any) => {
      setTimerDescription('');
      invalidateTimer();
      invalidateWorkLogs();
      refetch();
      const log = result?.log;
      toast({
        title: 'Work logged',
        description: result?.capped
          ? 'That timer ran for more than 24 hours, so the entry was capped at 24h 0m. Remove it and log the time manually if that is not right.'
          : `Logged ${log?.hours ?? 0}h ${log?.minutes ?? 0}m.`,
        variant: result?.capped ? 'destructive' : undefined,
      });
    },
    onError: (err: any) => {
      invalidateTimer();
      toast({
        title: 'Could not stop the timer',
        description: err?.message || 'Please try again.',
        variant: 'destructive',
      });
    },
  });

  const discardTimer = useMutation({
    mutationFn: async () => apiRequest('DELETE', '/api/work-logs/timer'),
    onSuccess: () => {
      setTimerDescription('');
      invalidateTimer();
      toast({
        title: 'Timer discarded',
        description: 'No work log entry was created.',
      });
    },
    onError: (err: any) => {
      invalidateTimer();
      toast({
        title: 'Could not discard the timer',
        description: err?.message || 'Please try again.',
        variant: 'destructive',
      });
    },
  });

  const timerBusy =
    startTimer.isPending || stopTimer.isPending || discardTimer.isPending;

  return (
    <div className="max-w-4xl mx-auto py-6 space-y-6">
      <PageBreadcrumbs
        segments={[{ label: 'Operations' }, { label: 'Work Log' }]}
      />

      {showPayRuns && (
        <Tabs
          value={tab}
          onValueChange={(value) => setTab(value as 'log' | 'pay')}
        >
          <TabsList>
            <TabsTrigger value="log">Work Log</TabsTrigger>
            <TabsTrigger value="pay">Payroll</TabsTrigger>
          </TabsList>
        </Tabs>
      )}

      {canPickPerson && people.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <label
            htmlFor="work-log-person"
            className="text-sm font-medium text-gray-700"
          >
            Viewing
          </label>
          <Select
            value={personId ?? 'all'}
            onValueChange={(value) =>
              setPersonId(value === 'all' ? null : value)
            }
          >
            <SelectTrigger id="work-log-person" className="w-64">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everyone</SelectItem>
              {people.map((person) => (
                <SelectItem key={person.userId} value={person.userId}>
                  {person.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {tab === 'pay' && showPayRuns ? (
        // Payroll goes one person at a time: the dropdown above picks whose
        <PayRunsPanel personId={personId} onPickPerson={setPersonId} />
      ) : (
      <>

      <div
        className={`grid grid-cols-1 gap-4 ${
          summary.anyInPayRuns || personId ? 'sm:grid-cols-4' : 'sm:grid-cols-3'
        }`}
        aria-label="Work log totals"
      >
        {[
          ['This Week', summary.totals.week],
          ['This Month', summary.totals.month],
          // Only meaningful once hours have been paid on a timesheet
          ...(summary.anyInPayRuns || personId
            ? [['Outstanding', summary.totals.outstanding]]
            : []),
          ['All Time', summary.totals.all],
        ].map(([label, total]) => (
          <Card key={label} className="shadow-sm">
            <CardContent className="pt-4 pb-4">
              <div className="text-sm text-gray-600">{label}</div>
              <div className="text-xl font-semibold text-brand-primary tabular-nums">
                {isLoading
                  ? 'Loading...'
                  : error
                    ? 'Unavailable'
                    : formatWorkMinutes(Number(total))}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {canAdd && (
        <Card className="shadow-sm">
          <CardHeader className="pb-4">
            <CardTitle className="text-lg font-semibold text-gray-900">
              Time Your Work
            </CardTitle>
          </CardHeader>
          <CardContent>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <div
                  className={`font-mono text-3xl tabular-nums ${
                    activeTimer ? 'text-brand-orange' : 'text-gray-400'
                  }`}
                  role="timer"
                  aria-label="Elapsed work time"
                >
                  {formatElapsed(activeTimer ? elapsedSeconds : 0)}
                </div>
                <div className="mt-1 text-sm text-gray-600">
                  {activeTimer
                    ? `Running since ${new Date(activeTimer.startedAt).toLocaleTimeString()}`
                    : 'Start the timer and we will log the elapsed time for you.'}
                </div>
              </div>

              <div className="flex items-center gap-2">
                {activeTimer ? (
                  <>
                    <Button
                      type="button"
                      onClick={() => stopTimer.mutate()}
                      disabled={timerBusy}
                      className="bg-brand-orange hover:bg-brand-orange-dark text-white font-medium px-6"
                    >
                      {stopTimer.isPending ? 'Stopping...' : 'Stop Work'}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => discardTimer.mutate()}
                      disabled={timerBusy}
                      className="text-gray-500 hover:text-red-600 hover:bg-red-50"
                    >
                      Discard
                    </Button>
                  </>
                ) : (
                  <Button
                    type="button"
                    onClick={() => startTimer.mutate()}
                    disabled={timerBusy}
                    className="bg-brand-orange hover:bg-brand-orange-dark text-white font-medium px-6"
                  >
                    {startTimer.isPending ? 'Starting...' : 'Start Work'}
                  </Button>
                )}
              </div>
            </div>

            <div className="mt-4">
              <label
                htmlFor="timer-description"
                className="block text-sm font-medium text-gray-700 mb-1.5"
              >
                What are you working on?{' '}
                <span className="text-gray-500 font-normal">(optional)</span>
              </label>
              <Textarea
                id="timer-description"
                value={timerDescription}
                onChange={(e) => setTimerDescription(e.target.value)}
                placeholder={
                  activeTimer?.description ||
                  'Describe what you worked on (optional)...'
                }
                rows={2}
                className="resize-none"
              />
              <p className="mt-1 text-sm text-gray-500">
                Saved with the entry when you stop the timer.
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {canCreateLogs && (
        <Card className="shadow-sm">
          <CardHeader className="pb-4">
            <CardTitle className="text-lg font-semibold text-gray-900">
              Log Your Work
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                createLog.mutate();
              }}
              className="space-y-4"
            >
              {canManageTimesheets && (allUsersResponse?.people.length ?? 0) > 0 && (
                <div>
                  <label
                    htmlFor="work-log-for"
                    className="block text-sm font-medium text-gray-700 mb-1.5"
                  >
                    Logging hours for
                  </label>
                  <Select
                    value={logForUserId ?? (user as any)?.id ?? ''}
                    onValueChange={setLogForUserId}
                  >
                    <SelectTrigger id="work-log-for" className="w-64">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {allUsersResponse!.people.map((person) => (
                        <SelectItem key={person.userId} value={person.userId}>
                          {person.userId === (user as any)?.id
                            ? `${person.name} (me)`
                            : person.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {logForUserId && logForUserId !== (user as any)?.id && (
                    <p className="text-sm text-gray-600 mt-1">
                      For someone who sends hours by text or spreadsheet. The
                      entry records that you typed it in.
                    </p>
                  )}
                </div>
              )}

              {/* Date field - compact styling */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Work Date
                </label>
                <Input
                  type="date"
                  value={workDate}
                  onChange={(e) => setWorkDate(e.target.value)}
                  required
                  className="w-full sm:w-48"
                />
              </div>

              {/* Time input - grouped visually as one unit */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Time Spent
                </label>
                <div className="flex items-center gap-3 p-3 border rounded-lg bg-gray-50">
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      min={0}
                      max={23}
                      value={hours}
                      onChange={(e) => setHours(Number(e.target.value))}
                      placeholder="0"
                      required
                      className="w-16 text-center bg-white"
                    />
                    <span className="text-sm text-gray-600 font-medium">
                      hours
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <Input
                      type="number"
                      min={0}
                      max={59}
                      value={minutes}
                      onChange={(e) => setMinutes(Number(e.target.value))}
                      placeholder="0"
                      required
                      className="w-16 text-center bg-white"
                    />
                    <span className="text-sm text-gray-600 font-medium">
                      minutes
                    </span>
                  </div>
                </div>
              </div>

              {/* Work description - moved below time and made optional */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Work Description{' '}
                  <span className="text-gray-500 font-normal">(optional)</span>
                </label>
                <Textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Describe what you worked on (optional)..."
                  rows={3}
                  className="resize-none"
                />
              </div>

              {/* Submit button */}
              <div className="pt-2">
                <Button
                  type="submit"
                  disabled={createLog.isPending}
                  className="bg-brand-orange hover:bg-brand-orange-dark text-white font-medium px-6"
                >
                  {createLog.isPending ? 'Logging...' : 'Log Work'}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      )}

      {/* Work Logs List - improved with better visual separation */}
      <Card className="shadow-sm">
        <CardHeader className="pb-4">
          <div className="flex items-center justify-between">
            <CardTitle className="text-lg font-semibold text-gray-900">
              {selectedPersonName
                ? `${selectedPersonName}'s Work Logs`
                : canViewAllLogs
                  ? 'All Work Logs'
                  : 'My Work Logs'}
            </CardTitle>
            <Button
              onClick={() =>
                queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] })
              }
              variant="outline"
              size="sm"
              className="text-sm"
            >
              Refresh
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {isLoading && (
            <div className="py-8 text-center text-gray-500">
              Loading work logs...
            </div>
          )}

          {error && (
            <div className="py-8 text-center">
              <div className="text-red-600 font-medium">Error loading logs</div>
              <div className="text-sm text-gray-500 mt-1">{error.message}</div>
            </div>
          )}

          {!isLoading && !error && (
            <div className="space-y-4">
              {summary.groups.length === 0 && (
                <div className="py-8 text-center text-gray-500">
                  No work logs found. Start by logging your first work session
                  above.
                </div>
              )}

              <Accordion type="multiple" defaultValue={[summary.currentWeek]}>
                {summary.groups.map((week) => (
                  <AccordionItem key={week.key} value={week.key}>
                    <AccordionTrigger className="gap-3 text-left hover:no-underline">
                      <span className="flex flex-1 flex-wrap items-center justify-between gap-2 pr-2">
                        <span>
                          {format(parseISO(week.key), 'MMM d, yyyy')} –{' '}
                          {format(
                            addDays(parseISO(week.key), 6),
                            'MMM d, yyyy'
                          )}
                        </span>
                        <span className="text-sm text-brand-orange">
                          {formatWorkMinutes(week.minutes)} · {week.count}{' '}
                          {week.count === 1 ? 'entry' : 'entries'}
                        </span>
                      </span>
                    </AccordionTrigger>
                    <AccordionContent className="space-y-4">
                      <WeekEntries
                        week={week.key}
                        personId={personId}
                        renderLog={(log: any) => (
                          <div
                            key={log?.id || Math.random()}
                            className={`border rounded-lg p-4 space-y-3 ${
                              // Paid entries are subdued: history, not to-dos
                              log.payLineStatus === 'paid' ||
                              log.payBatchStatus === 'paid'
                                ? 'bg-gray-100 border-gray-200 opacity-70'
                                : 'bg-gray-50 border-gray-200'
                            }`}
                          >
                            {/* Date worked and time recorded - top of the box */}
                            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-200 pb-2">
                              <span className="font-semibold text-gray-900">
                                {format(
                                  parseISO(workLogDate(log.workDate || log.createdAt)),
                                  'EEE, MMM d, yyyy'
                                )}
                              </span>
                              <span className="font-semibold text-brand-orange tabular-nums">
                                {log.hours}h {log.minutes}m
                              </span>
                            </div>

                            {/* Main work description */}
                            <div className="text-gray-900 leading-relaxed">
                              {log.description}
                            </div>

                            {/* Metadata row - secondary information */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-4 text-sm text-gray-600">
                                {log.createdAt && (
                                  <span>
                                    Logged {formatDateTimeInAppTz(log.createdAt)}
                                    {log.editedAt && (
                                      <span className="text-gray-500">
                                        {' '}
                                        · edited {formatDateTimeInAppTz(log.editedAt)}
                                      </span>
                                    )}
                                  </span>
                                )}
                                {log?.userId !== (user as any)?.id &&
                                  !personId && (
                                  <span className="text-brand-primary text-sm px-2 py-1 bg-brand-primary-lighter rounded-full">
                                    Other user
                                  </span>
                                )}
                                {(summary.anyInPayRuns || log.payBatchId != null || log.excludedFromPayroll) && (
                                  <PayStatusBadge
                                    status={logPayStatus({
                                      payBatchId: log.payBatchId,
                                      excludedFromPayroll: log.excludedFromPayroll,
                                      batchStatus: log.payBatchStatus,
                                      lineStatus: log.payLineStatus,
                                    }, summary.dueThrough ? {
                                      workDate: workLogDate(log.workDate),
                                      dueThrough: summary.dueThrough,
                                    } : undefined)}
                                    earlierPeriod={
                                      !!summary.currentPayPeriod &&
                                      workLogDate(log.workDate) <
                                        summary.currentPayPeriod.start
                                    }
                                    payPeriod={
                                      summary.paySchedule
                                        ? periodContaining(workLogDate(log.workDate), summary.paySchedule)
                                        : null
                                    }
                                    payday={log.payday}
                                    paidOn={log.paidOn}
                                    initiatedOn={log.initiatedOn}
                                  />
                                )}
                                {log.enteredById &&
                                  log.enteredById !== log.userId && (
                                    <span className="text-sm text-gray-600">
                                      Entered for them
                                    </span>
                                  )}
                              </div>

                              <div className="flex items-center gap-1">
                                {!isWorkLogLocked(log) &&
                                  (canEditWorkLog(permissionUser, log) ||
                                  (canEditOwnLogs &&
                                    log?.userId === (user as any)?.id) ||
                                  canEditAllLogs) && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => openEditDialog(log)}
                                    disabled={updateLog.isPending}
                                    className="text-gray-500 hover:text-brand-primary hover:bg-brand-primary-lighter text-sm px-2 py-1"
                                  >
                                    Edit
                                  </Button>
                                )}
                                {!isWorkLogLocked(log) &&
                                  (canDeleteWorkLog(permissionUser, log) ||
                                  (canDeleteOwnLogs &&
                                    log?.userId === (user as any)?.id) ||
                                  canDeleteAllLogs) && (
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() => deleteLog.mutate(log?.id)}
                                    disabled={deleteLog.isPending}
                                    className="text-gray-400 hover:text-red-600 hover:bg-red-50 text-sm px-2 py-1"
                                  >
                                    Remove
                                  </Button>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      />
                    </AccordionContent>
                  </AccordionItem>
                ))}
              </Accordion>
              {hasNextPage && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isFetchingNextPage}
                  onClick={() => fetchNextPage()}
                >
                  {isFetchingNextPage ? 'Loading...' : 'Load Older Weeks'}
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      </>
      )}

      <Dialog
        open={!!editingLog}
        onOpenChange={(open) => {
          if (!open) closeEditDialog();
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onPointerDownOutside={(event) => {
            if (updateLog.isPending) event.preventDefault();
          }}
          onEscapeKeyDown={(event) => {
            if (updateLog.isPending) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>Edit Work Log</DialogTitle>
            <DialogDescription>
              Update the date, time spent, or description for this entry.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateLog.mutate();
            }}
            className="space-y-4"
          >
            <div>
              <label
                htmlFor="edit-work-date"
                className="block text-sm font-medium text-gray-700 mb-1.5"
              >
                Work Date
              </label>
              <Input
                id="edit-work-date"
                type="date"
                value={editWorkDate}
                onChange={(e) => setEditWorkDate(e.target.value)}
                required
                className="w-full sm:w-48"
              />
            </div>

            <div>
              <p className="block text-sm font-medium text-gray-700 mb-1.5">
                Time Spent
              </p>
              <div className="flex items-center gap-3 p-3 border rounded-lg bg-gray-50">
                <div className="flex items-center gap-2">
                  <Input
                    id="edit-hours"
                    type="number"
                    min={0}
                    max={24}
                    value={editHours}
                    onChange={(e) => {
                      const nextHours = Number(e.target.value);
                      setEditHours(nextHours);
                      if (nextHours >= 24) setEditMinutes(0);
                    }}
                    required
                    aria-label="Hours"
                    className="w-16 text-center bg-white"
                  />
                  <label
                    htmlFor="edit-hours"
                    className="text-sm text-gray-600 font-medium"
                  >
                    hours
                  </label>
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    id="edit-minutes"
                    type="number"
                    min={0}
                    max={editHours >= 24 ? 0 : 59}
                    value={editMinutes}
                    onChange={(e) => setEditMinutes(Number(e.target.value))}
                    required
                    aria-label="Minutes"
                    className="w-16 text-center bg-white"
                  />
                  <label
                    htmlFor="edit-minutes"
                    className="text-sm text-gray-600 font-medium"
                  >
                    minutes
                  </label>
                </div>
              </div>
            </div>

            <div>
              <label
                htmlFor="edit-work-description"
                className="block text-sm font-medium text-gray-700 mb-1.5"
              >
                Work Description{' '}
                <span className="text-gray-500 font-normal">(optional)</span>
              </label>
              <Textarea
                id="edit-work-description"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                placeholder="Describe what you worked on (optional)..."
                rows={3}
                className="resize-none"
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={closeEditDialog}
                disabled={updateLog.isPending}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={updateLog.isPending}
                className="bg-brand-orange hover:bg-brand-orange-dark text-white"
              >
                {updateLog.isPending ? 'Saving...' : 'Save Changes'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
