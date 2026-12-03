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
import { canDeleteWorkLog, canEditWorkLog } from '@shared/auth-utils';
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
import {
  Accordion,
  AccordionItem,
  AccordionTrigger,
  AccordionContent,
} from '@/components/ui/accordion';
import { formatWorkMinutes, workLogDate } from '@/lib/work-log-summary';

type Report = {
  totals: { week: number; month: number; all: number };
  currentWeek: string;
  groups: { key: string; minutes: number; count: number }[];
  nextWeek: string | null;
};

type EntryCursor = { date: string; id: number } | null;

function WeekEntries({
  week,
  renderLog,
}: {
  week: string;
  renderLog: (log: WorkLog) => ReactNode;
}) {
  const query = useInfiniteQuery({
    queryKey: ['/api/work-logs', 'week', week],
    initialPageParam: null as EntryCursor,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ week });
      if (pageParam) {
        params.set('beforeDate', pageParam.date);
        params.set('beforeId', String(pageParam.id));
      }
      return (await apiRequest('GET', `/api/work-logs?${params}`)) as {
        data: WorkLog[];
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

function formatLoggedAt(value: string | Date) {
  const logged = new Date(value);
  if (Number.isNaN(logged.getTime())) return '';
  const day = logged.toLocaleDateString('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const time = logged.toLocaleTimeString('en-US', {
    timeZone: APP_TIMEZONE,
    hour: 'numeric',
    minute: '2-digit',
  });
  return `${day} at ${time}`;
}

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
  } = usePermissions(['WORK_LOGS_EDIT_ALL', 'WORK_LOGS_DELETE_ALL']);

  const canCreateLogs = canAdd;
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
    queryKey: ['/api/work-logs', 'summary', todayDateInputValue()],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ summary: 'true' });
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
      totals: logsResponse?.pages[0].totals || { week: 0, month: 0, all: 0 },
      currentWeek: logsResponse?.pages[0].currentWeek || '',
      groups: logsResponse?.pages.flatMap((page) => page.groups) || [],
    }),
    [logsResponse]
  );

  const createLog = useMutation({
    mutationFn: async () => {
      const data = await apiRequest('POST', '/api/work-logs', {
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
      queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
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
      queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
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
      queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
      refetch(); // Force refetch to update the list immediately
    },
  });

  // --- Start work / stop work stopwatch ---
  const { data: timerResponse } = useQuery({
    queryKey: ['/api/work-logs/timer'],
    queryFn: async () => apiRequest('GET', '/api/work-logs/timer'),
    enabled: !!user && !!canCreateLogs,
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
      queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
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

      <div
        className="grid grid-cols-1 sm:grid-cols-3 gap-4"
        aria-label="Work log totals"
      >
        {[
          ['This Week', summary.totals.week],
          ['This Month', summary.totals.month],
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

      {canCreateLogs && (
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
              {canViewAllLogs ? 'All Work Logs' : 'My Work Logs'}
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
                          <span className="block">
                            {format(parseISO(week.key), 'EEE, MMM d')} –{' '}
                            {format(
                              addDays(parseISO(week.key), 6),
                              'EEE, MMM d, yyyy'
                            )}
                          </span>
                          <span className="block text-sm font-normal text-gray-500">
                            Submitted{' '}
                            {format(
                              addDays(parseISO(week.key), 7),
                              'EEE, MMM d'
                            )}{' '}
                            at noon
                          </span>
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
                        renderLog={(log: any) => (
                          <div
                            key={log?.id || Math.random()}
                            className="bg-gray-50 border border-gray-200 rounded-lg p-4 space-y-3"
                          >
                            {/* Date worked and time recorded - top of the box */}
                            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-200 pb-2">
                              <span className="font-semibold text-gray-900">
                                {format(
                                  parseISO(
                                    workLogDate(log.workDate || log.createdAt)
                                  ),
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
                                    Logged {formatLoggedAt(log.createdAt)}
                                    {log.editedAt && (
                                      <span className="text-gray-500">
                                        {' '}
                                        · edited {formatLoggedAt(log.editedAt)}
                                      </span>
                                    )}
                                  </span>
                                )}
                                {log?.userId !== (user as any)?.id && (
                                  <span className="text-brand-primary text-sm px-2 py-1 bg-brand-primary-lighter rounded-full">
                                    Other user
                                  </span>
                                )}
                              </div>

                              <div className="flex items-center gap-1">
                                {(canEditWorkLog(permissionUser, log) ||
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
                                {(canDeleteWorkLog(permissionUser, log) ||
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
