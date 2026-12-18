import { eventRequestPatchSchema } from '@shared/event-request-patch';
import { eventRequestCrossFieldIssues } from '@shared/schema';

/**
 * Value rules for edits (PATCH /api/event-requests/:id).
 *
 * EVENT_PATCH_VALIDATION picks what happens when an edit breaks a rule:
 *   shadow  (default) save it anyway and log the problem (what PATCH has done
 *           since save-path PR-A)
 *   enforce refuse the save with a 400 that names the field
 *   off     don't check
 * The older EVENT_PATCH_SHADOW_VALIDATION=off still turns checking off.
 *
 * Before switching to enforce, search the production logs for
 * "PATCH VALIDATION" to see which real edits would have been refused.
 * See docs/event-request-save-path-consolidation.md (PR-C).
 */
export type PatchValidationMode = 'off' | 'shadow' | 'enforce';

export function patchValidationMode(env: NodeJS.ProcessEnv = process.env): PatchValidationMode {
  const value = (env.EVENT_PATCH_VALIDATION ?? '').trim().toLowerCase();
  if (value === 'enforce') return 'enforce';
  if (value === 'off' || env.EVENT_PATCH_SHADOW_VALIDATION === 'off') return 'off';
  return 'shadow';
}

export interface PatchIssue {
  path: string;
  message: string;
}

// The fields each cross-field rule compares, by the field its issue names.
const CROSS_FIELD_GROUPS: Record<string, string[]> = {
  estimatedSandwichCountMax: ['estimatedSandwichCountMin', 'estimatedSandwichCountMax'],
  actualAttendance: ['actualAttendance', 'attendanceAdults', 'attendanceTeens', 'attendanceKids'],
  eventEndTime: ['eventStartTime', 'eventEndTime'],
};

/**
 * Problems with an edit. Field rules check only the fields being sent.
 * Rules that compare two fields use the saved event for whichever side isn't
 * being sent, and only count when the edit touches one of those fields: an
 * old record that already breaks a rule can still have other fields edited.
 */
export function eventPatchIssues(
  updates: Record<string, unknown>,
  existing: Record<string, unknown>
): PatchIssue[] {
  const parsed = eventRequestPatchSchema.safeParse(updates);
  if (!parsed.success) {
    return parsed.error.issues.map((issue) => ({
      path: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
  }

  const sent = new Set(Object.keys(updates));
  const merged: Record<string, unknown> = { ...existing };
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value !== undefined) merged[key] = value;
  }
  return eventRequestCrossFieldIssues(merged as Parameters<typeof eventRequestCrossFieldIssues>[0]).filter(
    (issue) => (CROSS_FIELD_GROUPS[issue.path] ?? [issue.path]).some((field) => sent.has(field))
  );
}

/** The 400 body for a refused edit. */
export function patchValidationError(issues: PatchIssue[]) {
  return {
    error: 'Validation failed',
    message: `${issues[0].message} (field: ${issues[0].path})`,
    details: issues,
  };
}
