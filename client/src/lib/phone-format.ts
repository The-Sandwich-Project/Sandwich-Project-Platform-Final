/**
 * The one way to show a phone number on screen: (404) 555-1234.
 *
 * Accepts whatever is stored (digits only, dashes, dots, spaces, a leading
 * +1 or 1). A US number with 10 digits, or 11 starting with 1, is shown as
 * (XXX) XXX-XXXX, keeping any extension ("x123"). Anything else (international
 * numbers, two numbers in one field, notes) is returned unchanged so nothing
 * is lost. Display only: store and send numbers as they are.
 */
export function formatPhoneDisplay(value: string | null | undefined): string {
  if (value == null) return '';
  const raw = String(value).trim();
  if (!raw) return '';

  // Split off an extension: "x123", "ext 123", "ext. 123"
  const extMatch = raw.match(/^(.*?)(?:\s*(?:x|ext\.?|extension)\s*(\d+))$/i);
  const main = extMatch ? extMatch[1] : raw;
  const ext = extMatch ? extMatch[2] : '';

  // Only reformat if the main part is just a phone number (digits and the
  // usual punctuation); otherwise it's free text and we leave it alone.
  if (!/^[\d\s().+\-]+$/.test(main)) return raw;

  let digits = main.replace(/\D/g, '');
  // An explicit "+" country code other than +1 is international: leave it.
  if (main.trim().startsWith('+') && !(digits.length === 11 && digits.startsWith('1'))) return raw;
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  if (digits.length !== 10) return raw;

  const formatted = `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  return ext ? `${formatted} x${ext}` : formatted;
}
