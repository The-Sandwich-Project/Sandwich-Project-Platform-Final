import { normalizeAnalystFinalResponse } from '../services/ai-analyst-response';

describe('normalizeAnalystFinalResponse', () => {
  it('accepts a valid JSON answer unchanged', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({ analysis: 'We collected 1,200 sandwiches.' })
    );
    expect(result?.response).toEqual({
      analysis: 'We collected 1,200 sandwiches.',
    });
    expect(result?.issues).toEqual([]);
  });

  it('extracts JSON wrapped in code fences or surrounding text', () => {
    const fenced = normalizeAnalystFinalResponse(
      '```json\n{"analysis":"Fenced"}\n```'
    );
    expect(fenced?.response.analysis).toBe('Fenced');
    const prefixed = normalizeAnalystFinalResponse(
      'Here is the answer:\n{"analysis":"Prefixed"}'
    );
    expect(prefixed?.response.analysis).toBe('Prefixed');
  });

  it('uses a plain-prose answer as the analysis', () => {
    const result = normalizeAnalystFinalResponse('There were 42 events.');
    expect(result?.response).toEqual({ analysis: 'There were 42 events.' });
  });

  it('repairs tables with missing titles, nulls and too many rows', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Table follows',
        table: {
          columns: ['Org', 'Count'],
          rows: Array.from({ length: 70 }, (_, i) => [
            i === 0 ? null : `Org ${i}`,
            i,
          ]),
        },
      })
    );
    expect(result?.response.table?.title).toBe('Results');
    expect(result?.response.table?.rows).toHaveLength(50);
    expect(result?.response.table?.rows[0]).toEqual(['', 0]);
    expect(result?.notes).toEqual([
      'The table shows the first 50 of 70 rows; ask a narrower question to see the rest.',
    ]);
  });

  it('adds no table note when the table itself is dropped', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'No rows',
        table: {
          title: 'Wide',
          columns: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'],
          rows: [],
        },
      })
    );
    expect(result?.response).toEqual({ analysis: 'No rows' });
    expect(result?.notes).toEqual([]);
  });

  it('returns null for cut-off JSON so the caller retries', () => {
    expect(
      normalizeAnalystFinalResponse('{"analysis":"We collected')
    ).toBeNull();
    expect(
      normalizeAnalystFinalResponse('```json\n{"analysis":"We coll')
    ).toBeNull();
  });

  it('only accepts numbers or numeric strings as chart values', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Chart',
        chart: {
          type: 'bar',
          title: 'Counts',
          data: [
            { name: 'A', value: '1,200' },
            { name: 'B', value: '' },
            { name: 'C', value: true },
            { name: 'D', value: 5 },
          ],
        },
      })
    );
    expect(result?.response.chart?.data).toEqual([
      { name: 'A', value: 1200 },
      { name: 'D', value: 5 },
    ]);
    expect(result?.notes).toEqual([
      'The chart leaves out 2 points with no usable value.',
    ]);
  });

  it('drops a chart it cannot repair but keeps the analysis', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Down 20%',
        chart: { type: 'bar', data: [{ name: 'Change', value: -20 }] },
      })
    );
    expect(result?.response).toEqual({ analysis: 'Down 20%' });
    expect(result?.issues).toContain(
      'dropped chart that did not fit the contract'
    );
  });

  it('returns null for empty output or JSON without analysis', () => {
    expect(normalizeAnalystFinalResponse('')).toBeNull();
    expect(normalizeAnalystFinalResponse(null)).toBeNull();
    expect(normalizeAnalystFinalResponse('{"table":null}')).toBeNull();
  });
});
