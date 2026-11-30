import React from 'react';
import { needsStatusReview } from '@shared/event-status-counts';
import { formatEventDay } from '@/lib/date-utils';

interface NeedsReviewDatesProps {
  status: unknown;
  createdAt?: string | Date | null;
  desiredEventDate?: string | Date | null;
}

const DAY_FORMAT: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' };

/**
 * Read-only "Received … · Originally requested …" line for the edit form,
 * shown only for events in the Needs Review tab (blank/retired/unrecognized
 * status). Those open straight into the edit form, which otherwise never
 * shows when the request came in or which date the group asked for.
 */
export function NeedsReviewDates({ status, createdAt, desiredEventDate }: NeedsReviewDatesProps) {
  if (!needsStatusReview(status)) return null;

  // createdAt is a real moment in time: show its day in Eastern.
  // desiredEventDate is date-only (UTC midnight): formatEventDay keeps the right day.
  const received = createdAt
    ? new Date(createdAt).toLocaleDateString('en-US', { ...DAY_FORMAT, timeZone: 'America/New_York' })
    : '';
  const requested = formatEventDay(desiredEventDate, DAY_FORMAT);

  return (
    <div className="text-sm text-gray-700 mt-1" data-testid="needs-review-dates">
      <span>Received {received && received !== 'Invalid Date' ? received : 'unknown'}</span>
      <span className="mx-2 text-gray-400">·</span>
      <span>Originally requested {requested || 'no date on file'}</span>
    </div>
  );
}
