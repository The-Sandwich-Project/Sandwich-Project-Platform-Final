#!/usr/bin/env node
/**
 * Minimum font size gate: nothing on screen in this app is smaller than 14px.
 *
 * Flags, in client/src:
 *   - Tailwind `text-xs` (12px by default) and arbitrary sizes under 14px
 *     (`text-[11px]`, `text-[0.75rem]`)
 *   - CSS `font-size` under 14px / 0.875rem
 *   - inline React `fontSize` under 14 (style props, chart ticks and labels)
 *
 * Use `text-sm` (14px) as the smallest size.
 *
 * PDF exports are skipped: jsPDF sizes are print points, not screen pixels.
 *
 * Usage: node scripts/check-min-font-size.mjs
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'client', 'src');
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.css']);
// Files that build printed PDFs (point sizes, not screen text).
const SKIP = [/pdf/i, /weekly-collections-report\.tsx$/, /group-collections-viewer\.tsx$/];

// Each rule captures a number and its unit; it fails when that is under 14px.
const NUM = '([0-9]*\\.?[0-9]+)';
const RULES = [
  { re: /(?<![\w-])text-xs(?![\w-])/g, why: '`text-xs` is 12px; use `text-sm`' },
  { re: new RegExp(`(?<![\\w-])text-\\[${NUM}(px|rem|em)\\]`, 'g'), why: 'arbitrary text size; use `text-sm` or larger' },
  { re: new RegExp(`font-size:\\s*${NUM}(px|rem|em)`, 'g'), why: 'CSS font-size' },
  { re: new RegExp(`fontSize:\\s*['"]?${NUM}(px|rem|em)?['"]?\\s*[,}]`, 'g'), why: 'inline fontSize' },
];

function tooSmall(value, unit) {
  const n = Number(value);
  if (unit === 'rem' || unit === 'em') return n < 0.875;
  return n < 14; // px, or a bare React number (px)
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue;
      walk(full, out);
    } else if (EXTENSIONS.has(path.extname(name))) {
      out.push(full);
    }
  }
  return out;
}

const problems = [];
for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file);
  if (SKIP.some((re) => re.test(rel))) continue;
  const lines = readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, i) => {
    for (const { re, why } of RULES) {
      for (const m of line.matchAll(re)) {
        if (m[1] !== undefined && !tooSmall(m[1], m[2])) continue;
        problems.push(`${rel}:${i + 1}  ${m[0].trim()}  (${why}, under 14px)`);
      }
    }
  });
}

if (problems.length) {
  console.error(`Text smaller than 14px found (${problems.length}):\n`);
  for (const p of problems) console.error(`  ${p}`);
  console.error('\nThe smallest size in this app is 14px (`text-sm`).');
  process.exit(1);
}
console.log('Minimum font size check passed: nothing under 14px.');
