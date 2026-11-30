import React from 'react';
import { useEventRequestContext } from '../context/EventRequestContext';
import { useEventDialogState } from '../context/EventDialogContext';
import { useEventFilters } from '../hooks/useEventFilters';
import { EventListSkeleton } from '../EventCardSkeleton';
import { Button } from '@/components/ui/button';
import { NEEDS_REVIEW_TAB } from '@shared/event-status-counts';
import { getEffectiveEventDate } from '@shared/event-validation-utils';
import { formatEventDay } from '@/lib/date-utils';

/**
 * Events whose status is blank, retired or unrecognized. They're counted in
 * "All" but no status tab lists them, so they get this tab (it only appears
 * while there are any). The fix is to open each one and pick a current
 * status; scripts/reconcile-event-statuses.ts lists them with a proposed
 * mapping for bulk review.
 */
export const NeedsReviewTab: React.FC = () => {
  const { isLoading } = useEventRequestContext();
  const { setSelectedEventRequest, setIsEditing, openDialog } = useEventDialogState();
  const { filterRequestsByStatus } = useEventFilters();
  const requests = filterRequestsByStatus(NEEDS_REVIEW_TAB);

  return (
    <>
      <div className="flex items-center justify-between mb-4 px-4">
        <div className="text-sm text-gray-600">
          {isLoading
            ? 'Loading...'
            : `${requests.length} event${requests.length !== 1 ? 's' : ''} with a status that needs review`}
        </div>
      </div>

      <div className="space-y-3 px-4">
        {isLoading ? (
          <EventListSkeleton count={3} />
        ) : requests.length === 0 ? (
          <div className="text-center py-8 text-gray-500">
            Every event has a current status.
          </div>
        ) : (
          requests.map((request) => {
            const date = getEffectiveEventDate(request);
            const contact = [request.firstName, request.lastName].filter(Boolean).join(' ');
            return (
              <div
                key={request.id}
                className="flex flex-col md:flex-row md:items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
                data-testid={`needs-review-event-${request.id}`}
              >
                <div className="min-w-0">
                  <div className="font-semibold text-[#236383] truncate">
                    {request.organizationName || '(no organization name)'}
                  </div>
                  <div className="text-sm text-gray-700">
                    #{request.id}
                    {contact ? ` · ${contact}` : ''}
                    {date ? ` · ${formatEventDay(date as string | Date)}` : ''}
                  </div>
                  <div className="text-sm text-amber-900">
                    Stored status:{' '}
                    <code className="rounded bg-amber-100 px-1">
                      {request.status ? JSON.stringify(request.status) : '(blank)'}
                    </code>
                  </div>
                </div>
                <div className="flex gap-2 shrink-0">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSelectedEventRequest(request);
                      setIsEditing(false);
                      openDialog('eventDetails');
                    }}
                  >
                    View
                  </Button>
                  <Button
                    size="sm"
                    className="bg-[#236383] hover:bg-[#1a4d66] text-white"
                    onClick={() => {
                      setSelectedEventRequest(request);
                      setIsEditing(true);
                      openDialog('eventDetails');
                    }}
                  >
                    Set status
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </>
  );
};
