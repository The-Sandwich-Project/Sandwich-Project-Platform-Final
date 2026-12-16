import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock } from 'lucide-react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { useResourcePermissions } from '@/hooks/useResourcePermissions';
import { useToast } from '@/hooks/use-toast';
import { apiRequest } from '@/lib/queryClient';

const TIMER_URL = '/api/work-logs/timer';
type Timer = {
  id: number;
  startedAt: string;
  pausedAt: string | null;
  pausedMilliseconds: number;
  description: string | null;
};
type TimerResponse = {
  timer?: Timer | null;
  log?: { hours: number; minutes: number };
  capped?: boolean;
};
type Action = 'start' | 'pause' | 'resume' | 'stop' | 'discard';

function useTimerController() {
  const { user } = useAuth();
  const { canAdd } = useResourcePermissions('WORK_LOGS');
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{ timerId: number | null; description: string } | null>(null);
  const key = [TIMER_URL, user?.id] as const;
  const query = useQuery({
    queryKey: key,
    queryFn: async () => await apiRequest('GET', TIMER_URL) as TimerResponse,
    enabled: Boolean(user && canAdd),
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const timer = query.data?.timer ?? null;
  const timerId = timer?.id ?? null;
  const description = draft?.timerId === timerId ? draft.description : '';
  const setDescription = (value: string) => setDraft({ timerId, description: value });

  useEffect(() => {
    if (query.isSuccess) setDraft((current) => current?.timerId === timerId ? current : null);
  }, [query.isSuccess, timerId]);
  const action = useMutation({
    onMutate: () => queryClient.cancelQueries({ queryKey: key }),
    mutationFn: async (kind: Action): Promise<TimerResponse> => {
      if (kind === 'discard') {
        return apiRequest('DELETE', TIMER_URL, { timerId: timer?.id });
      }
      return apiRequest('POST', `${TIMER_URL}/${kind}`, {
        ...(kind !== 'start' && { timerId: timer?.id }),
        ...((kind === 'start' || kind === 'stop') && { description: description.trim() || undefined }),
      });
    },
    onSuccess: (result, kind) => {
      queryClient.setQueryData<TimerResponse>(key, { timer: result.timer ?? null });
      if (kind === 'start' || kind === 'stop' || kind === 'discard') setDraft(null);
      if (kind === 'stop') {
        void queryClient.invalidateQueries({ queryKey: ['/api/work-logs'] });
        void queryClient.invalidateQueries({ queryKey: ['/api/work-log-pay'] });
        toast({
          title: 'Work logged',
          description: result.capped
            ? 'The timer exceeded 24 hours. The saved entry was capped at 24 hours.'
            : `Logged ${result.log?.hours ?? 0}h ${result.log?.minutes ?? 0}m.`,
        });
      }
    },
    onError: (error: Error) => {
      void queryClient.invalidateQueries({ queryKey: key });
      toast({ title: 'Could not update the timer', description: error.message, variant: 'destructive' });
    },
  });
  return { canAdd, query, timer, action, description, setDescription };
}

const WorkTimerContext = createContext<ReturnType<typeof useTimerController> | null>(null);

export function WorkTimerProvider({ children }: { children: ReactNode }) {
  const controller = useTimerController();
  return <WorkTimerContext.Provider value={controller}>{children}</WorkTimerContext.Provider>;
}

export function useWorkTimer() {
  const timer = useContext(WorkTimerContext);
  if (!timer) throw new Error('WorkTimerProvider is required');
  return timer;
}

function elapsedSeconds(timer: Timer | null) {
  if (!timer) return 0;
  const end = timer.pausedAt ? Date.parse(timer.pausedAt) : Date.now();
  return Math.max(0, Math.floor((end - Date.parse(timer.startedAt) - (timer.pausedMilliseconds ?? 0)) / 1000));
}

export function WorkTimerClock({ className }: { className?: string }) {
  const { timer } = useWorkTimer();
  const [, setTick] = useState(0);
  const running = Boolean(timer && !timer.pausedAt);
  useEffect(() => {
    if (!running) return;
    const interval = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(interval);
  }, [running]);

  const seconds = elapsedSeconds(timer);
  const time = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((value) => String(value).padStart(2, '0')).join(':');
  return <span role="timer" aria-label="Elapsed work time" className={className}>{time}</span>;
}

export function WorkTimerControls({ allowDiscard = false }: { allowDiscard?: boolean }) {
  const { timer, query, action } = useWorkTimer();
  const disabled = action.isPending || query.isPending || query.isError;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        className="min-h-11"
        disabled={disabled}
        onClick={() => action.mutate(!timer ? 'start' : timer.pausedAt ? 'resume' : 'pause')}
      >
        {!timer ? 'Start' : timer.pausedAt ? 'Resume' : 'Pause'}
      </Button>
      {timer && (
        <Button type="button" size="sm" variant="outline" className="min-h-11" disabled={disabled} onClick={() => action.mutate('stop')}>
          Stop & save
        </Button>
      )}
      {timer && allowDiscard && (
        <Button type="button" size="sm" variant="ghost" className="min-h-11" disabled={disabled}
          onClick={() => {
            if (window.confirm('Discard this timer and its recorded time?')) action.mutate('discard');
          }}
        >
          Discard
        </Button>
      )}
    </div>
  );
}

export function WorkTimerBanner({ href }: { href: string }) {
  // The mobile shell is also used by public pages.
  const controller = useContext(WorkTimerContext);
  if (!controller?.canAdd) return null;
  const { timer, query } = controller;

  return (
    <section aria-label="Work timer" className="shrink-0 border-b border-brand-light-blue bg-brand-tint px-3 py-1.5 text-brand-ink">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="flex min-h-11 flex-wrap items-center gap-x-2">
          <Clock aria-hidden="true" className="h-4 w-4" />
          <Link href={href} className="inline-flex min-h-11 items-center font-semibold text-brand-primary underline">Work Log</Link>
          {query.isError ? (
            <Button size="sm" variant="outline" className="min-h-11" onClick={() => void query.refetch()}>Retry timer</Button>
          ) : timer && (
            <>
              <span className="text-sm">{timer.pausedAt ? 'Paused' : 'Running'}</span>
              <WorkTimerClock className="font-mono font-semibold tabular-nums" />
            </>
          )}
        </div>
        <WorkTimerControls />
      </div>
    </section>
  );
}
