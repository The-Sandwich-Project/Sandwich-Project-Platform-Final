/**
 * "Has your organization done an event with us before?" on the public interest
 * form: Yes / No / Not Sure. The app stores 'yes' | 'no' | 'i_dont_know'.
 *
 * The Event Requests sheet sync used to store the form's text as-is, so about
 * 320 production events hold 'Yes', 'No' or "I'm not sure" (checked
 * 2026-12-16). Those rows are left alone; anything that reads the field goes
 * through normalizePreviouslyHosted, and new imports are stored normalized.
 */
export type PreviouslyHosted = 'yes' | 'no' | 'i_dont_know';

export function normalizePreviouslyHosted(value: unknown): PreviouslyHosted {
  if (typeof value !== 'string') return 'i_dont_know';
  const v = value.trim().toLowerCase().replace(/[^a-z]/g, '');
  if (v === 'yes' || v === 'y' || v === 'true') return 'yes';
  if (v === 'no' || v === 'n' || v === 'false') return 'no';
  // 'Not Sure', "I'm not sure", 'i_dont_know', blank, anything else.
  return 'i_dont_know';
}

/** What the event card shows for each answer. */
export const PREVIOUSLY_HOSTED_LABELS: Record<PreviouslyHosted, string> = {
  yes: 'Yes',
  no: 'No - First Time',
  i_dont_know: 'Not Sure',
};
