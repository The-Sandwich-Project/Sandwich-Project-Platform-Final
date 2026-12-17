/**
 * Edits (PATCH) were only ever checked in log-only "shadow" mode, so an edit
 * could save -500 sandwiches, a "99:99 banana" start time or a minimum
 * estimate above the maximum. EVENT_PATCH_VALIDATION=enforce now refuses them;
 * the default stays shadow (log only) until production logs show which real
 * edits would be refused.
 */
import {
  eventPatchIssues,
  patchValidationError,
  patchValidationMode,
} from '../../server/utils/event-patch-validation';

describe('patchValidationMode', () => {
  it('defaults to shadow (log only), as before', () => {
    expect(patchValidationMode({})).toBe('shadow');
    expect(patchValidationMode({ EVENT_PATCH_VALIDATION: 'something-else' })).toBe('shadow');
  });

  it('enforce and off are opt-in', () => {
    expect(patchValidationMode({ EVENT_PATCH_VALIDATION: 'enforce' })).toBe('enforce');
    expect(patchValidationMode({ EVENT_PATCH_VALIDATION: ' ENFORCE ' })).toBe('enforce');
    expect(patchValidationMode({ EVENT_PATCH_VALIDATION: 'off' })).toBe('off');
  });

  it('keeps the old EVENT_PATCH_SHADOW_VALIDATION=off switch working', () => {
    expect(patchValidationMode({ EVENT_PATCH_SHADOW_VALIDATION: 'off' })).toBe('off');
    // ...unless enforcement is asked for explicitly
    expect(
      patchValidationMode({ EVENT_PATCH_SHADOW_VALIDATION: 'off', EVENT_PATCH_VALIDATION: 'enforce' })
    ).toBe('enforce');
  });
});

describe('eventPatchIssues', () => {
  const saved = {
    id: 1,
    status: 'scheduled',
    estimatedSandwichCountMin: 100,
    estimatedSandwichCountMax: 200,
    eventStartTime: '10:00',
    eventEndTime: '12:00',
    actualAttendance: 50,
  };

  it('accepts ordinary edits', () => {
    expect(eventPatchIssues({ estimatedSandwichCount: 300, planningNotes: 'Call Tuesday' }, saved)).toEqual([]);
    expect(eventPatchIssues({ eventStartTime: '1:30 PM', eventEndTime: '' }, saved)).toEqual([]);
    expect(eventPatchIssues({ estimatedSandwichCount: null }, saved)).toEqual([]); // clearing a field
  });

  it('refuses impossible values in the fields being sent', () => {
    expect(eventPatchIssues({ estimatedSandwichCount: -500 }, saved)[0].path).toBe('estimatedSandwichCount');
    expect(eventPatchIssues({ estimatedSandwichCount: 12.7 }, saved)[0].path).toBe('estimatedSandwichCount');
    expect(eventPatchIssues({ eventStartTime: '99:99 banana' }, saved)[0].path).toBe('eventStartTime');
    expect(eventPatchIssues({ status: 'party_time' }, saved)[0].path).toBe('status');
  });

  it('checks two-field rules against the saved event for the side not sent', () => {
    // max lowered below the saved min (100)
    expect(eventPatchIssues({ estimatedSandwichCountMax: 50 }, saved)).toEqual([
      expect.objectContaining({ path: 'estimatedSandwichCountMax' }),
    ]);
    // end moved before the saved start (10:00)
    expect(eventPatchIssues({ eventEndTime: '9:00' }, saved)).toEqual([
      expect.objectContaining({ path: 'eventEndTime' }),
    ]);
    // breakdown above the saved total (50)
    expect(eventPatchIssues({ attendanceAdults: 40, attendanceKids: 20 }, saved)).toEqual([
      expect.objectContaining({ path: 'actualAttendance' }),
    ]);
  });

  it("doesn't block editing other fields on a record that already breaks a rule", () => {
    const legacy = { ...saved, estimatedSandwichCountMin: 900, estimatedSandwichCountMax: 100 };
    expect(eventPatchIssues({ planningNotes: 'Updated notes' }, legacy)).toEqual([]);
    // ...but touching the broken pair still has to fix it
    expect(eventPatchIssues({ estimatedSandwichCountMax: 150 }, legacy)).toHaveLength(1);
    expect(eventPatchIssues({ estimatedSandwichCountMax: 1000 }, legacy)).toEqual([]);
  });
});

describe('patchValidationError', () => {
  it('names the first field to fix and lists every issue', () => {
    const body = patchValidationError([
      { path: 'eventEndTime', message: 'The end time is before the start time' },
      { path: 'status', message: 'Status must be one of: new' },
    ]);
    expect(body.error).toBe('Validation failed');
    expect(body.message).toBe('The end time is before the start time (field: eventEndTime)');
    expect(body.details).toHaveLength(2);
  });
});
