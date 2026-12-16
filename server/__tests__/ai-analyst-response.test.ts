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
  it('keeps key findings and next steps, cleaning bullet markers', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Collections dipped in late spring.',
        keyFindings: [
          '- May was the lowest month',
          '',
          42,
          'Lead time peaked in June',
        ],
        nextSteps: ['1. Recruit summer groups by March'],
      })
    );
    expect(result?.response).toEqual({
      analysis: 'Collections dipped in late spring.',
      keyFindings: ['May was the lowest month', 'Lead time peaked in June'],
      nextSteps: ['Recruit summer groups by March'],
    });
  });

  it('caps findings and next steps and drops empty lists', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Answer',
        keyFindings: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
        nextSteps: [],
      })
    );
    expect(result?.response.keyFindings).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(result?.response.nextSteps).toBeUndefined();
  });

  it('keeps a two-series chart', () => {
    const chart = {
      type: 'line',
      title: 'Collected vs planned',
      data: [
        { name: 'Jan 2026', value: 57287, value2: 20625 },
        { name: 'Feb 2026', value: 48484, value2: 19587 },
      ],
      valueLabel: 'Collected',
      value2Label: 'Planned',
    };
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({ analysis: 'Chart', chart })
    );
    expect(result?.response.chart).toEqual(chart);
  });

  it('regroups a chart that flattened several measures into one series', () => {
    // The shape that drew a zigzag: one point per month per measure, with
    // the measure name glued onto the label.
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Chart',
        chart: {
          type: 'line',
          title: '2026 YTD',
          data: [
            { name: '2026-01 Collected', value: 57287 },
            { name: '2026-01 Planned', value: 20625 },
            { name: '2026-01 LeadTimeDays', value: 29.11 },
            { name: '2026-02 Collected', value: 48484 },
            { name: '2026-02 Planned', value: 19587 },
            { name: '2026-02 LeadTimeDays', value: 32.09 },
          ],
        },
      })
    );
    expect(result?.response.chart).toEqual({
      type: 'line',
      title: '2026 YTD',
      data: [
        { name: '2026-01', value: 57287, value2: 20625 },
        { name: '2026-02', value: 48484, value2: 19587 },
      ],
      valueLabel: 'Collected',
      value2Label: 'Planned',
    });
    expect(result?.notes).toContain(
      'The chart shows Collected and Planned; LeadTimeDays is in the table or text instead.'
    );
  });

  it('leaves ordinary labels with spaces alone', () => {
    const data = [
      { name: 'Smith Elementary', value: 400 },
      { name: 'First Baptist', value: 300 },
      { name: 'Acme Corp', value: 200 },
      { name: 'Girl Scouts', value: 100 },
    ];
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Top groups',
        chart: { type: 'bar', title: 'Top groups', data },
      })
    );
    expect(result?.response.chart?.data).toEqual(data);
    expect(result?.response.chart?.value2Label).toBeUndefined();
  });

  it('drops value2 from a pie chart', () => {
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Pie',
        chart: {
          type: 'pie',
          title: 'Status',
          data: [{ name: 'Completed', value: 10, value2: 3 }],
          value2Label: 'Other',
        },
      })
    );
    expect(result?.response.chart?.data).toEqual([
      { name: 'Completed', value: 10 },
    ]);
    expect(result?.response.chart?.value2Label).toBeUndefined();
  });
  it('does not regroup category labels that share a last word', () => {
    const data = [
      { name: 'North Elementary', value: 400 },
      { name: 'South Elementary', value: 300 },
      { name: 'North Middle', value: 200 },
      { name: 'South Middle', value: 100 },
      { name: 'North High', value: 90 },
      { name: 'South High', value: 80 },
    ];
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Schools',
        chart: { type: 'bar', title: 'Schools', data },
      })
    );
    expect(result?.response.chart?.data).toEqual(data);
  });

  it('does not regroup when a period/measure pair repeats', () => {
    const data = [
      { name: '2026-01 Collected', value: 1 },
      { name: '2026-01 Collected', value: 2 },
      { name: '2026-02 Planned', value: 3 },
      { name: '2026-02 Planned', value: 4 },
    ];
    const result = normalizeAnalystFinalResponse(
      JSON.stringify({
        analysis: 'Dupes',
        chart: { type: 'line', title: 'Dupes', data },
      })
    );
    expect(result?.response.chart?.data).toEqual(data);
  });
});
