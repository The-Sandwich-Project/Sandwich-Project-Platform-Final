/**
 * Status & Toolkit Section
 *
 * Handles event status selection and toolkit status tracking.
 */
import * as React from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { STATUS_DEFINITIONS } from '../constants';
import { allowedNextStatuses } from '@shared/event-status-workflow';
import type { EventStatus } from '@shared/event-status-workflow';
import type { EventFormData } from './types';

interface StatusToolkitSectionProps {
  formData: EventFormData;
  setFormData: React.Dispatch<React.SetStateAction<any>>;
  eventRequest: any | null;
  onStatusChange: (newStatus: EventStatus) => void;
}

export const StatusToolkitSection: React.FC<StatusToolkitSectionProps> = ({
  formData,
  setFormData,
  eventRequest,
  onStatusChange,
}) => {
  // An existing event saved with a blank status (listed under "Needs Review")
  // shows as "No status" rather than pretending to be New, so New can be picked.
  const BLANK_STATUS = '__no_status__';
  const effectiveStatus =
    formData.status || (eventRequest && !eventRequest.status ? BLANK_STATUS : eventRequest?.status) || 'new';

  return (
    <>
      {/* Status */}
      <div>
        <Label htmlFor="status">Status</Label>
        <Select value={effectiveStatus} onValueChange={onStatusChange}>
          <SelectTrigger data-testid="select-status">
            <SelectValue placeholder="Select status" />
          </SelectTrigger>
          <SelectContent className="z-[200]" position="popper" sideOffset={5}>
            <SelectItem value={effectiveStatus}>
              {effectiveStatus === BLANK_STATUS
                ? 'No status'
                : STATUS_DEFINITIONS[effectiveStatus as EventStatus]?.label || effectiveStatus}{' '}
              (Current)
            </SelectItem>
            {allowedNextStatuses(effectiveStatus)
              .filter(s => s !== effectiveStatus)
              .map(status => (
                <SelectItem key={status} value={status}>
                  {STATUS_DEFINITIONS[status]?.label || status}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        {effectiveStatus && STATUS_DEFINITIONS[effectiveStatus as EventStatus] && (
          <p className="text-sm text-gray-500 mt-1">
            {STATUS_DEFINITIONS[effectiveStatus as EventStatus].definition}
          </p>
        )}
      </div>

    </>
  );
};
