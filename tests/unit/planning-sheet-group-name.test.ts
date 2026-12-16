import {
  looseGroupName,
  planningSheetGroupName,
  sheetGroupNameMatchesEvent,
} from '../../server/services/planning-sheet-group-name';

describe('planning sheet group name with department', () => {
  it('writes organization then department with a space, no dash', () => {
    expect(planningSheetGroupName('Emory University', 'Biology Dept')).toBe('Emory University Biology Dept');
    expect(planningSheetGroupName('  Emory   University ', ' Biology  Dept ')).toBe('Emory University Biology Dept');
    expect(planningSheetGroupName('Emory University', '')).toBe('Emory University');
    expect(planningSheetGroupName('Emory University', null)).toBe('Emory University');
  });

  it("doesn't repeat a department the organization name already has", () => {
    expect(planningSheetGroupName('Emory University Biology Dept', 'Biology Dept')).toBe('Emory University Biology Dept');
    expect(planningSheetGroupName('Biology Dept', 'biology dept')).toBe('Biology Dept');
  });

  it('matches the organization alone, as before', () => {
    expect(sheetGroupNameMatchesEvent('emory  university', { organizationName: 'Emory University', department: 'Biology Dept' })).toBe(true);
    expect(sheetGroupNameMatchesEvent('Emory University', { organizationName: 'Emory University' })).toBe(true);
  });

  it('falls back to organization + department, ignoring punctuation', () => {
    const event = { organizationName: 'Emory University', department: 'Biology Dept.' };
    expect(sheetGroupNameMatchesEvent('Emory University Biology Dept', event)).toBe(true);
    expect(sheetGroupNameMatchesEvent('Emory University - Biology Dept', event)).toBe(true);
    expect(sheetGroupNameMatchesEvent('Emory University (Biology Dept)', event)).toBe(true);
    expect(sheetGroupNameMatchesEvent('EMORY UNIVERSITY – BIOLOGY DEPT', event)).toBe(true);
  });

  it("doesn't match a different department or no department", () => {
    expect(sheetGroupNameMatchesEvent('Emory University Chemistry Dept', { organizationName: 'Emory University', department: 'Biology Dept' })).toBe(false);
    expect(sheetGroupNameMatchesEvent('Emory University Biology Dept', { organizationName: 'Emory University', department: null })).toBe(false);
    expect(sheetGroupNameMatchesEvent('', { organizationName: '', department: '' })).toBe(false);
  });

  it('treats & as "and"', () => {
    expect(looseGroupName('Smith & Co.')).toBe(looseGroupName('Smith and Co'));
    expect(sheetGroupNameMatchesEvent('Acme Research and Development', { organizationName: 'Acme', department: 'Research & Development' })).toBe(true);
  });
});
