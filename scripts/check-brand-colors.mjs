#!/usr/bin/env node
/**
 * Brand color gate: purple never appears in this app. Brand colors only.
 *
 * Flags, in client/src, shared, server, client/index.html and tailwind.config.ts:
 *   - the words purple / violet / indigo / fuchsia (Tailwind classes like
 *     `bg-purple-100`, color names in lookups, CSS, comments)
 *   - hex (#rgb, #rrggbb, #rrggbbaa), rgb()/rgba() and hsl()/hsla() colors
 *     whose hue is 250-320 degrees (violet through purple) and that aren't nearly gray
 *
 * Use the replacements by role instead:
 *   buttons / active tabs and icons    -> brand-primary  #236383
 *   badges, tags, cards, chart tiles   -> brand-light-blue #47B3CB accent,
 *                                         brand-tint #E9EFF3 background,
 *                                         brand-ink #114154 text
 *
 * A line that must keep the word (e.g. a color value saved on old database
 * rows, mapped to a brand color) can carry `color-check-ignore` with a reason.
 *
 * Usage: node scripts/check-brand-colors.mjs  (npm run check:brand-colors)
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGETS = ['client/src', 'shared', 'server', 'client/index.html', 'tailwind.config.ts'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.html']);

const WORD = /purple|violet|indigo|fuchsia/i;
const HEX = /#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z_-])/gi;
const RGB = /rgba?\(\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*,?\s*(\d{1,3})/gi;
const HSL = /hsla?\(\s*(-?\d+(?:\.\d+)?)(?:deg)?\s*,?\s*(\d+(?:\.\d+)?)%\s*,?\s*(\d+(?:\.\d+)?)%/gi;

function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return { h: h * 60, s, l };
}

// Purple range, ignoring near-grays (low saturation) and near-black/white.
const isPurple = ({ h, s, l }) => h >= 250 && h <= 320 && s >= 0.2 && l > 0.08 && l < 0.99;

function hexToRgb(hex) {
  let h = hex.toLowerCase();
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  h = h.slice(0, 6);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}

function walk(target, out = []) {
  const full = path.join(ROOT, target);
  if (!existsSync(full)) return out;
  if (!statSync(full).isDirectory()) {
    out.push(full);
    return out;
  }
  for (const name of readdirSync(full)) {
    // Tests aren't rendered; the brand-safe-color tests list purple on purpose.
    if (name === 'node_modules' || name === '__tests__') continue;
    const child = path.join(target, name);
    if (statSync(path.join(ROOT, child)).isDirectory()) walk(child, out);
    else if (EXTENSIONS.has(path.extname(name))) out.push(path.join(ROOT, child));
  }
  return out;
}

const SELF = fileURLToPath(import.meta.url);
const problems = [];
for (const target of TARGETS) {
  for (const file of walk(target)) {
    if (file === SELF) continue;
    const rel = path.relative(ROOT, file);
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (line.includes('color-check-ignore')) return;
      const where = `${rel}:${i + 1}`;
      const word = line.match(WORD);
      if (word) problems.push(`${where}  "${word[0]}"`);
      for (const m of line.matchAll(HEX)) {
        // Skip things that only look like hex: "#123" issue numbers, URL anchors.
        if (m[1].length === 3 && /^\d+$/.test(m[1])) continue;
        if (isPurple(hsl(...hexToRgb(m[1])))) problems.push(`${where}  ${m[0]}`);
      }
      for (const m of line.matchAll(RGB)) {
        if (isPurple(hsl(+m[1], +m[2], +m[3]))) problems.push(`${where}  ${m[0]})`);
      }
      for (const m of line.matchAll(HSL)) {
        const h = ((+m[1] % 360) + 360) % 360;
        if (isPurple({ h, s: +m[2] / 100, l: +m[3] / 100 })) problems.push(`${where}  ${m[0]})`);
      }
    });
  }
}

if (problems.length) {
  console.error(`Brand color check failed: ${problems.length} purple color(s). Purple is never used in this app.\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error(
    '\nUse brand colors by role: buttons/active tabs/icons brand-primary (#236383); ' +
      'badges/tags/cards brand-light-blue (#47B3CB) accent on brand-tint (#E9EFF3) with brand-ink (#114154) text.'
  );
  process.exit(1);
}
console.log('Brand color check passed: no purple colors.');
