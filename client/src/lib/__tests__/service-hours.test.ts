import {
  isIncompleteEntry,
  missingFields,
  parseHours,
  totalHours,
  type ServiceEntry,
} from '../service-hours';

const row = (p: Partial<ServiceEntry>): ServiceEntry => ({
  date: '',
  hours: '',
  description: '',
  ...p,
});

describe('service hours totals', () => {
  it('counts dated draft rows that have no description yet (QA-02)', () => {
    const entries = [
      row({ date: '2026-11-02', hours: '2.5' }),
      row({ date: '2026-11-09', hours: '1.5' }),
    ];
    expect(totalHours(entries)).toBe(4);
  });

  it('ignores blank and invalid hours', () => {
    expect(
      totalHours([row({ hours: '' }), row({ hours: 'abc' }), row({ hours: '-2' }), row({ hours: '3' })])
    ).toBe(3);
  });

  it('parseHours rejects blanks and negatives', () => {
    expect(parseHours('')).toBeNull();
    expect(parseHours('  ')).toBeNull();
    expect(parseHours('-1')).toBeNull();
    expect(parseHours('0')).toBe(0);
    expect(parseHours('1.5')).toBe(1.5);
  });

  it('flags started-but-unfinished rows', () => {
    expect(isIncompleteEntry(row({}))).toBe(false);
    expect(isIncompleteEntry(row({ date: '2026-11-02', hours: '2' }))).toBe(true);
    expect(missingFields(row({ date: '2026-11-02', hours: '2' }))).toEqual(['description']);
    expect(
      isIncompleteEntry(row({ date: '2026-11-02', hours: '2', description: 'Prep' }))
    ).toBe(false);
  });
});
