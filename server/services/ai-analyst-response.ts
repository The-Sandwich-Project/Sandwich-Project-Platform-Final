import {
  aiAnalystChartSchema,
  aiAnalystResponseSchema,
  aiAnalystTableSchema,
  type AiAnalystResponse,
} from '@shared/ai-analyst-contract';

/**
 * Turns the model's final message into a response the UI can render.
 *
 * The model is asked for a JSON object, but in practice it sometimes wraps it
 * in ```json fences, adds a sentence before it, answers in plain prose, or
 * produces a table/chart that misses a limit (a null cell, a missing title,
 * 70 rows). None of those should cost the user the whole answer, so this:
 *   - extracts the JSON object from fenced or surrounding text,
 *   - falls back to the plain text as the analysis when there is no JSON,
 *   - repairs what it safely can in the table/chart and drops either one
 *     (keeping the written analysis) if it still doesn't fit the contract.
 *
 * Returns null when there is no usable answer: empty output, or output that
 * was meant to be JSON but is unfinished (e.g. cut off by the token limit),
 * so the caller can retry rather than show a fragment.
 *
 * `issues` is for server logs; `notes` are user-facing caveats (rows or
 * points left out) to add to the response's dataQualityNotes.
 */
export function normalizeAnalystFinalResponse(
  content: string | null | undefined
): { response: AiAnalystResponse; issues: string[]; notes: string[] } | null {
  const text = (content ?? '').trim();
  if (!text) return null;

  const issues: string[] = [];
  const notes: string[] = [];
  const parsed = extractJsonObject(text);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const unfenced = stripFences(text);
    if (unfenced.startsWith('{') || unfenced.startsWith('[')) {
      // Structured output that doesn't parse is unfinished, not prose.
      return null;
    }
    issues.push('final message was not JSON; used it as plain text');
    return plainText(unfenced, issues, notes);
  }

  const candidate = parsed as Record<string, unknown>;
  const direct = aiAnalystResponseSchema.safeParse(candidate);
  if (direct.success) return { response: direct.data, issues, notes };

  const analysisRaw =
    typeof candidate.analysis === 'string' ? candidate.analysis.trim() : '';
  if (!analysisRaw) {
    issues.push('JSON had no analysis text');
    return null;
  }

  const response: AiAnalystResponse = {
    analysis: truncate(analysisRaw, 6_000),
  };

  if (candidate.table != null) {
    const tableNotes: string[] = [];
    const table = aiAnalystTableSchema.safeParse(
      repairTable(candidate.table, tableNotes)
    );
    if (table.success) {
      response.table = table.data;
      notes.push(...tableNotes);
    }
    else issues.push('dropped table that did not fit the contract');
  }
  if (candidate.chart != null) {
    const chartNotes: string[] = [];
    const chart = aiAnalystChartSchema.safeParse(
      repairChart(candidate.chart, chartNotes)
    );
    if (chart.success) {
      response.chart = chart.data;
      notes.push(...chartNotes);
    }
    else issues.push('dropped chart that did not fit the contract');
  }

  if (notes.length) issues.push(...notes);
  return { response, issues, notes };
}

function plainText(text: string, issues: string[], notes: string[]) {
  if (!text) return null;
  return { response: { analysis: truncate(text, 6_000) }, issues, notes };
}

function stripFences(text: string): string {
  return text
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim();
}

function extractJsonObject(text: string): unknown {
  const attempts = [text, stripFences(text)];
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) attempts.push(fenced[1].trim());
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first !== -1 && last > first) attempts.push(text.slice(first, last + 1));

  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt);
    } catch {
      // try the next shape
    }
  }
  return null;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function cell(value: unknown): string | number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value == null) return '';
  if (typeof value === 'string') return truncate(value, 160);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return truncate(JSON.stringify(value), 160);
}

function repairTable(raw: unknown, notes: string[]): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const table = raw as Record<string, unknown>;
  if (!Array.isArray(table.columns) || !Array.isArray(table.rows)) return raw;

  const columns = table.columns
    .slice(0, 8)
    .map((column) => truncate(String(column ?? '').trim() || '—', 80));
  const validRows = table.rows.filter(Array.isArray);
  if (validRows.length > 50) {
    notes.push(
      `The table shows the first 50 of ${validRows.length} rows; ask a narrower question to see the rest.`
    );
  }
  if (table.columns.length > 8) {
    notes.push(
      `The table shows the first 8 of ${table.columns.length} columns.`
    );
  }
  const rows = validRows
    .slice(0, 50)
    .map((row) => {
      const cells = (row as unknown[]).slice(0, columns.length).map(cell);
      while (cells.length < columns.length) cells.push('');
      return cells;
    });

  const title =
    typeof table.title === 'string' && table.title.trim()
      ? truncate(table.title.trim(), 120)
      : 'Results';
  return { title, columns, rows };
}

function numericValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function repairChart(raw: unknown, notes: string[]): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const chart = raw as Record<string, unknown>;
  if (!Array.isArray(chart.data)) return raw;

  const points = chart.data
    .map((point) => {
      if (!point || typeof point !== 'object') return null;
      const p = point as Record<string, unknown>;
      const value = numericValue(p.value);
      const name = String(p.name ?? p.label ?? '').trim();
      if (!name || value === null) return null;
      return { name: truncate(name, 80), value };
    })
    .filter((point): point is { name: string; value: number } => !!point);
  const skipped = chart.data.length - points.length;
  if (skipped > 0) {
    notes.push(
      `The chart leaves out ${skipped} point${skipped === 1 ? '' : 's'} with no usable value.`
    );
  }
  if (points.length > 60) {
    notes.push(
      `The chart shows the first 60 of ${points.length} points; ask a narrower question to see the rest.`
    );
  }
  const data = points.slice(0, 60);

  const type =
    typeof chart.type === 'string' ? chart.type.toLowerCase().trim() : chart.type;
  const title =
    typeof chart.title === 'string' && chart.title.trim()
      ? truncate(chart.title.trim(), 120)
      : 'Chart';
  const description =
    typeof chart.description === 'string' && chart.description.trim()
      ? truncate(chart.description.trim(), 400)
      : undefined;
  // Negative values (e.g. a decrease) stay invalid: the chart schema only
  // renders non-negative values, so such a chart is dropped and the analysis
  // text carries the numbers instead.
  return { type, title, data, ...(description ? { description } : {}) };
}
