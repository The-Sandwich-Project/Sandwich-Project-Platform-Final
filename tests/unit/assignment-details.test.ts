import {
  cleanIdList,
  detailsAfterIdChange,
  detailsPatchForIdChanges,
  touchesAssignmentIdsOnly,
} from '../../shared/assignment-details';

describe('detailsAfterIdChange', () => {
  const details = { a: { note: 'has van' }, b: {} };

  it('adds an empty entry for someone added to the list, keeping existing notes', () => {
    expect(detailsAfterIdChange(details, ['a', 'b'], ['a', 'b', 'c'], [])).toEqual({ a: { note: 'has van' }, b: {}, c: {} });
  });

  it('removes the entry of someone removed from the list', () => {
    expect(detailsAfterIdChange(details, ['a', 'b'], ['a'], [])).toEqual({ a: { note: 'has van' } });
  });

  it('keeps a tentative person\'s entry when they leave the confirmed list (their notes live there)', () => {
    expect(detailsAfterIdChange(details, ['a', 'b'], ['b'], ['a'])).toBeUndefined();
  });

  it('leaves entries the change did not touch, even ones not on the list', () => {
    expect(detailsAfterIdChange({ ...details, old: {} }, ['a', 'b'], ['a', 'b', 'c'], [])).toEqual({
      a: { note: 'has van' }, b: {}, old: {}, c: {},
    });
  });

  it('a missing or unreadable map stays missing (readers then use the list)', () => {
    expect(detailsAfterIdChange(null, [], ['a'], [])).toBeUndefined();
    expect(detailsAfterIdChange('not json', [], ['a'], [])).toBeUndefined();
    expect(detailsAfterIdChange(['a'], [], ['a'], [])).toBeUndefined();
  });

  it('reads a map stored as a JSON string and a list stored as a Postgres array string', () => {
    expect(detailsAfterIdChange('{"a":{}}', '{a}', '{a,b}', null)).toEqual({ a: {}, b: {} });
  });

  it('returns undefined when nothing changes', () => {
    expect(detailsAfterIdChange(details, ['a', 'b'], ['b', 'a'], [])).toBeUndefined();
  });
});

describe('detailsPatchForIdChanges', () => {
  const event = {
    assignedDriverIds: ['a'], tentativeDriverIds: [], driverDetails: { a: {} },
    assignedSpeakerIds: ['s1'], tentativeSpeakerIds: null, speakerDetails: { s1: { topic: 'intro' } },
    assignedVolunteerIds: null, tentativeVolunteerIds: null, volunteerDetails: null,
  };

  it('fills in the map for each list being saved without its map', () => {
    expect(detailsPatchForIdChanges(event, { assignedDriverIds: ['a', 'b'], assignedSpeakerIds: [] })).toEqual({
      driverDetails: { a: {}, b: {} },
      speakerDetails: {},
    });
  });

  it('leaves a map alone when the write sends it (the caller already chose it)', () => {
    expect(detailsPatchForIdChanges(event, { assignedDriverIds: ['b'], driverDetails: { b: { x: 1 } } })).toEqual({});
  });

  it('uses the tentative list the write sends, if any', () => {
    expect(detailsPatchForIdChanges(event, { assignedDriverIds: [], tentativeDriverIds: ['a'] })).toEqual({});
    expect(detailsPatchForIdChanges(event, { assignedDriverIds: [] })).toEqual({ driverDetails: {} });
  });

  it('does nothing without the earlier row or without list changes', () => {
    expect(detailsPatchForIdChanges(undefined, { assignedDriverIds: ['b'] })).toEqual({});
    expect(detailsPatchForIdChanges(event, { driversNeeded: 3 })).toEqual({});
  });
});

describe('touchesAssignmentIdsOnly / cleanIdList', () => {
  it('is true only when a list is sent without its map', () => {
    expect(touchesAssignmentIdsOnly({ assignedVolunteerIds: ['v'] })).toBe(true);
    expect(touchesAssignmentIdsOnly({ assignedVolunteerIds: ['v'], volunteerDetails: {} })).toBe(false);
    expect(touchesAssignmentIdsOnly({ status: 'scheduled' })).toBe(false);
  });

  it('drops blanks and exact repeats, keeps order and spacing, and returns the same list when clean', () => {
    expect(cleanIdList(['a', '', null, 'b', 'a', '  ', ' c'])).toEqual(['a', 'b', ' c']);
    const clean = ['a', 'b'];
    expect(cleanIdList(clean)).toBe(clean);
    expect(cleanIdList(null)).toBeNull();
  });
});
