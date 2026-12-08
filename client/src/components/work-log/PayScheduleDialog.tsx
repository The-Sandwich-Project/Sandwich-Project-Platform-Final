import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { apiRequest } from '@/lib/queryClient';
import {
  addDaysToKey,
  periodEndingOn,
  type PaySchedule,
} from '@shared/work-log-pay';
import { formatShortDay, formatTimeOfDay } from './pay-status';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function relative(days: number) {
  if (days === 0) return 'the last day of the period';
  return days > 0
    ? `${days} day${days === 1 ? '' : 's'} after the period ends`
    : `${-days} day${days === -1 ? '' : 's'} before the period ends`;
}

/** Edit the pay schedule. Nothing about it is hardcoded in the app. */
export function PayScheduleDialog({
  schedule,
  onClose,
  onSaved,
}: {
  schedule: PaySchedule;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState({
    ...schedule,
    reportRecipients: schedule.reportRecipients.join(', '),
  });
  const set = (patch: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...patch }));
  const num = (value: string) => (value === '' ? 0 : Number(value));

  const save = useMutation({
    mutationFn: async () =>
      apiRequest('PUT', '/api/work-log-pay/schedule', {
        ...draft,
        reportRecipients: draft.reportRecipients
          .split(/[,;\s]+/)
          .map((e) => e.trim())
          .filter(Boolean),
      }),
    onSuccess: onSaved,
  });

  // Live example so the numbers are easy to check
  let example: string | null = null;
  try {
    const p = periodEndingOn(draft.anchorPeriodEnd, { ...draft, reportRecipients: [] } as PaySchedule);
    example = `Example: ${formatShortDay(p.start)} – ${formatShortDay(p.end)}. Hours due ${formatShortDay(
      p.submissionDeadline.date
    )} ${formatTimeOfDay(p.submissionDeadline.time)}, approve by ${formatShortDay(
      p.approvalDeadline.date
    )} ${formatTimeOfDay(p.approvalDeadline.time)}, payday ${formatShortDay(p.payday)}, arrives ${formatShortDay(
      p.arrives
    )}.`;
  } catch {
    example = null;
  }

  const field = 'block text-sm font-medium text-gray-700';
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Pay schedule</DialogTitle>
          <DialogDescription>
            Used to suggest pay periods, paydays and deadlines. Reminders and automatic drafts will
            use it once they're built.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <label className={field}>
            Pay period length (days; 14 = every two weeks)
            <Input
              type="number"
              min={7}
              max={31}
              value={draft.periodDays}
              onChange={(e) => set({ periodDays: num(e.target.value) })}
            />
          </label>
          <label className={field}>
            A date any pay period ends on
            <Input
              type="date"
              value={draft.anchorPeriodEnd}
              onChange={(e) => set({ anchorPeriodEnd: e.target.value })}
            />
            <span className="text-sm font-normal text-gray-600">
              {draft.anchorPeriodEnd &&
                `Periods end on a ${WEEKDAYS[new Date(`${draft.anchorPeriodEnd}T00:00:00Z`).getUTCDay()]}, every ${draft.periodDays} days (e.g. ${formatShortDay(addDaysToKey(draft.anchorPeriodEnd, draft.periodDays))}).`}
            </span>
          </label>
          <label className={field}>
            Payday (payment initiated): days after the period ends
            <Input
              type="number"
              min={0}
              max={14}
              value={draft.paydayOffsetDays}
              onChange={(e) => set({ paydayOffsetDays: num(e.target.value) })}
            />
          </label>
          <label className={field}>
            Money arrives: days after payday
            <Input
              type="number"
              min={0}
              max={7}
              value={draft.depositLagDays}
              onChange={(e) => set({ depositLagDays: num(e.target.value) })}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className={field}>
              Hours due: days from period end
              <Input
                type="number"
                min={-14}
                max={14}
                value={draft.submissionDeadlineOffsetDays}
                onChange={(e) => set({ submissionDeadlineOffsetDays: num(e.target.value) })}
              />
              <span className="text-sm font-normal text-gray-600">
                {relative(draft.submissionDeadlineOffsetDays)}
              </span>
            </label>
            <label className={field}>
              at
              <Input
                type="time"
                value={draft.submissionDeadlineTime}
                onChange={(e) => set({ submissionDeadlineTime: e.target.value })}
              />
            </label>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className={field}>
              Approve & send by: days from period end
              <Input
                type="number"
                min={-14}
                max={14}
                value={draft.approvalDeadlineOffsetDays}
                onChange={(e) => set({ approvalDeadlineOffsetDays: num(e.target.value) })}
              />
              <span className="text-sm font-normal text-gray-600">
                {relative(draft.approvalDeadlineOffsetDays)}
              </span>
            </label>
            <label className={field}>
              at
              <Input
                type="time"
                value={draft.approvalDeadlineTime}
                onChange={(e) => set({ approvalDeadlineTime: e.target.value })}
              />
            </label>
          </div>
          <label className={field}>
            Send approved pay runs to (comma-separated emails)
            <Input
              value={draft.reportRecipients}
              onChange={(e) => set({ reportRecipients: e.target.value })}
              placeholder="name@example.org"
            />
          </label>
          {example && <p className="text-sm text-gray-700 bg-gray-50 rounded p-2">{example}</p>}
          <p className="text-sm text-gray-600">All times are Eastern.</p>
          {save.error && (
            <p className="text-sm text-red-600" role="alert">
              {(save.error as Error).message}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving...' : 'Save schedule'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
