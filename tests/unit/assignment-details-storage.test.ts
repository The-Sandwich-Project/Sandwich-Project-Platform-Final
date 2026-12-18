const mockReturning = jest.fn();
const mockWhere = jest.fn(() => ({ returning: mockReturning }));
const mockSet = jest.fn((values: Record<string, unknown>) => ({ where: mockWhere }));
const mockUpdate = jest.fn(() => ({ set: mockSet }));
jest.mock('../../server/db', () => ({ db: { update: mockUpdate, select: jest.fn() } }));
jest.mock('../../server/utils/production-safe-logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import { DatabaseStorage } from '../../server/database-storage';
import type { EventRequest } from '@shared/schema';

/**
 * storage.updateEventRequest keeps each assignment list and its details map
 * naming the same people (shared/assignment-details.ts), for every writer that
 * saves a list without its map.
 */
const stored = {
  id: 1,
  assignedDriverIds: ['d1'],
  tentativeDriverIds: ['d9'],
  driverDetails: { d1: { note: 'van' }, d9: { note: 'maybe' } },
  assignedSpeakerIds: ['s1'],
  speakerDetails: { s1: {} },
  assignedVolunteerIds: ['v1'],
  volunteerDetails: null,
} as unknown as EventRequest;

let storage: DatabaseStorage;
const written = () => mockSet.mock.calls[0][0];

beforeEach(() => {
  jest.clearAllMocks();
  mockReturning.mockResolvedValue([stored]);
  storage = new DatabaseStorage();
  jest.spyOn(storage, 'getEventRequest').mockResolvedValue(stored);
});
afterEach(() => jest.restoreAllMocks());

it('a speaker added through the list alone also appears in the map the card reads', async () => {
  await storage.updateEventRequest(1, { assignedSpeakerIds: ['s1', 's2'] } as any);
  expect(written()).toMatchObject({ assignedSpeakerIds: ['s1', 's2'], speakerDetails: { s1: {}, s2: {} } });
});

it('a driver removed through the list alone leaves the map; a tentative driver keeps their note', async () => {
  await storage.updateEventRequest(1, { assignedDriverIds: [] } as any);
  expect(written().driverDetails).toEqual({ d9: { note: 'maybe' } });
});

it('a write that sends its own map is left as sent', async () => {
  await storage.updateEventRequest(1, { assignedDriverIds: ['d2'], driverDetails: { d2: { x: 1 } } } as any);
  expect(written().driverDetails).toEqual({ d2: { x: 1 } });
  expect(storage.getEventRequest).not.toHaveBeenCalled();
});

it('no map is created where none existed', async () => {
  await storage.updateEventRequest(1, { assignedVolunteerIds: ['v1', 'v2'] } as any);
  expect(written()).not.toHaveProperty('volunteerDetails');
});

it('blank ids and repeats are dropped from saved lists', async () => {
  await storage.updateEventRequest(1, { assignedDriverIds: ['d1', '', 'd1', 'd2'], driverDetails: { d1: {}, d2: {} } } as any);
  expect(written().assignedDriverIds).toEqual(['d1', 'd2']);
});

it('an update that touches no assignment list reads nothing extra and changes nothing', async () => {
  await storage.updateEventRequest(1, { planningNotes: 'hello' } as any);
  expect(storage.getEventRequest).not.toHaveBeenCalled();
  expect(written()).not.toHaveProperty('driverDetails');
});
