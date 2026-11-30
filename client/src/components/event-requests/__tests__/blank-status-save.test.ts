jest.mock('@/lib/logger', () => ({ logger: { log() {}, warn() {}, error() {}, info() {} } }));
jest.mock('@/lib/queryClient', () => ({ apiRequest: jest.fn() }));

import { buildEventDataForServer, dropUnchangedFields } from '../form-utils';

/**
 * An event saved with a blank status is listed in the "Needs Review" tab and
 * fixed from the edit form. The form and its save baseline used to turn the
 * blank into 'new', so choosing New looked unchanged, was dropped from the
 * save, and the event stayed in Needs Review.
 *
 * This mirrors performSubmit's diff-based save: build the payload and the
 * baseline with the same builder, then drop unchanged fields.
 */

const baseFormData: any = {
  eventDate: '2026-06-15',
  backupDates: [],
  sandwichTypes: [],
  totalSandwichCount: 100,
  estimatedSandwichCountMin: 0,
  estimatedSandwichCountMax: 0,
  actualSandwichTypes: [],
  assignedRecipientIds: [],
  speakersNeeded: 0,
  driversNeeded: 0,
  volunteersNeeded: 0,
  estimatedAttendance: 0,
  adultCount: 0,
  childrenCount: 0,
  kidsAgeRange: '',
};

function diffSave(stored: string, original: any, current: any) {
  const options = {
    mode: 'edit' as const,
    hasEventRequest: true,
    eventRequestStatus: stored,
    sandwichMode: 'total' as const,
    actualSandwichMode: 'total' as const,
  };
  const eventData = buildEventDataForServer(current, options);
  const baselineData = buildEventDataForServer(original, options);
  dropUnchangedFields(eventData, baselineData);
  return eventData;
}

describe('saving an event whose stored status is blank', () => {
  // What buildFormDataFromEventRequest now produces for a blank stored status.
  const original = { ...baseFormData, status: '' };

  it('choosing New sends status: new', () => {
    const payload = diffSave('', original, { ...original, status: 'new' });
    expect(payload.status).toBe('new');
  });

  it('choosing another status sends it', () => {
    const payload = diffSave('', original, { ...original, status: 'in_process' });
    expect(payload.status).toBe('in_process');
  });

  it('editing something else leaves the status alone (no silent New)', () => {
    const payload = diffSave('', original, { ...original, totalSandwichCount: 150 });
    expect(payload).not.toHaveProperty('status');
  });

  it('an untouched blank event builds no status at all', () => {
    const payload = buildEventDataForServer(original, {
      mode: 'edit',
      hasEventRequest: true,
      eventRequestStatus: '',
      sandwichMode: 'total',
      actualSandwichMode: 'total',
    });
    expect(payload).not.toHaveProperty('status');
  });
});

describe('normal events are unchanged', () => {
  it('an unchanged status is still dropped; a changed one is sent', () => {
    const original = { ...baseFormData, status: 'in_process' };
    expect(diffSave('in_process', original, { ...original })).not.toHaveProperty('status');
    expect(diffSave('in_process', original, { ...original, status: 'scheduled' }).status).toBe('scheduled');
  });

  it('a new event (no stored record) still defaults to New', () => {
    const payload = buildEventDataForServer({ ...baseFormData, status: '' }, {
      mode: 'edit',
      hasEventRequest: false,
      sandwichMode: 'total',
      actualSandwichMode: 'total',
    });
    expect(payload.status).toBe('new');
  });
});
