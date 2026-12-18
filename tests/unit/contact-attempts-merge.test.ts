import { mergeContactAttemptsLog } from '../../shared/contact-attempts-merge';

const a = { attemptNumber: 1, timestamp: '2026-12-01T15:00:00.000Z', method: 'phone', outcome: 'no_answer', createdBy: 'u1' };
const b = { attemptNumber: 2, timestamp: '2026-12-03T15:00:00.000Z', method: 'email', outcome: 'sent', createdBy: 'u2' };
const c = { attemptNumber: 0, timestamp: '2026-12-02T15:00:00.000Z', method: 'text', outcome: 'replied', createdBy: 'u3' };

const renumber = (entries: any[]) => entries.map((e, i) => ({ ...e, attemptNumber: i + 1 }));

describe('mergeContactAttemptsLog', () => {
  it('keeps an attempt someone else logged after this page loaded', () => {
    // This tab loaded [a]; meanwhile someone logged b; this tab now logs c.
    const result = mergeContactAttemptsLog(renumber([a, b]), renumber([a]), renumber([a, c]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.log.map((e) => e.method)).toEqual(['phone', 'text', 'email']);
    expect(result.log.map((e) => e.attemptNumber)).toEqual([1, 2, 3]);
    expect(result.contactAttempts).toBe(3);
    expect(result.lastContactAttempt).toBe(b.timestamp);
  });

  it('applies an edit without dropping attempts logged meanwhile', () => {
    const edited = { ...a, outcome: 'left_voicemail' };
    const result = mergeContactAttemptsLog(renumber([a, b]), renumber([a]), renumber([edited]));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.log.map((e) => e.outcome)).toEqual(['left_voicemail', 'sent']);
  });

  it('deletes only the chosen attempt, and a repeat delete is harmless', () => {
    const result = mergeContactAttemptsLog(renumber([a, b]), renumber([a]), []);
    expect(result.ok && result.log.map((e) => e.method)).toEqual(['email']);
    const again = mergeContactAttemptsLog(renumber([b]), renumber([a, b]), renumber([b]));
    expect(again.ok && again.log.map((e) => e.method)).toEqual(['email']);
  });

  it('refuses an edit to an attempt someone else already changed', () => {
    const theirs = { ...a, notes: 'called back' };
    const mine = { ...a, outcome: 'left_voicemail' };
    const result = mergeContactAttemptsLog(renumber([theirs]), renumber([a]), renumber([mine]));
    expect(result.ok).toBe(false);
  });

  it('gives the same result as before when nothing changed in between', () => {
    const result = mergeContactAttemptsLog(renumber([a]), renumber([a]), renumber([a, b]));
    expect(result.ok && result.log).toEqual(renumber([a, b]));
  });

  it('treats a missing saved log as empty', () => {
    const result = mergeContactAttemptsLog(null, [], [c]);
    expect(result.ok && result.log).toEqual([{ ...c, attemptNumber: 1 }]);
  });
});
