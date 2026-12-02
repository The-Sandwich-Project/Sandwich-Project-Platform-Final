/**
 * Colors people pick themselves (Holding Zone categories, resource tags) are
 * stored as hex in the database. Off-brand hues are never shown, so a
 * saved color with hue 250-320 is shown as the
 * brand light teal instead. Everything else passes through unchanged.
 * scripts/check-brand-colors.mjs uses the same hue range for source code.
 */
export const BRAND_LIGHT_TEAL = '#47B3CB';
/** Navy text for anything drawn on/with the light-teal replacement (white or teal text on it fails 4.5:1). */
export const BRAND_INK = '#114154';

export function isOffBrandHue(hex: string): boolean {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex.trim());
  if (!m) return false;
  let h = m[1];
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max === min) return false;
  const l = (max + min) / 2;
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let hue: number;
  if (max === r) hue = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / d + 2;
  else hue = (r - g) / d + 4;
  hue *= 60;
  return hue >= 250 && hue <= 320 && s >= 0.2 && l > 0.08 && l < 0.99;
}

/**
 * Text color to pair with a saved color: brand ink when the saved color was
 * replaced by light teal, otherwise `fallback` (what the page used before).
 */
export function brandSafeTextColor<T>(color: string | null | undefined, fallback: T): T | string {
  return color && isOffBrandHue(color) ? BRAND_INK : fallback;
}

export function brandSafeColor<T extends string | null | undefined>(color: T): T | string {
  if (!color) return color;
  return isOffBrandHue(color) ? BRAND_LIGHT_TEAL : color;
}
