// jest.config.client.js runs this in America/New_York, where the bug showed.
jest.mock('@/lib/logger', () => ({ logger: { log() {}, warn() {}, error() {}, info() {} } }));
jest.mock('@/hooks/useActivityTracker', () => ({
  useActivityTracker: () => ({ trackView: jest.fn(), trackSearch: jest.fn(), trackFilter: jest.fn() }),
}));
// As /api/availability/events serializes them: timestamp column → UTC midnight.
const mockEvents = [
  {
    id: 1,
    title: 'Girl Scout Troop 25211',
    organizationName: 'Girl Scout Troop 25211',
    scheduledEventDate: '2026-12-02T00:00:00.000Z',
    startTime: null,
    endTime: null,
    eventAddress: null,
    status: 'scheduled',
    volunteers: [],
  },
  {
    id: 2,
    title: 'Olin',
    organizationName: 'Olin',
    scheduledEventDate: '2026-12-03T00:00:00.000Z',
    startTime: '10:00',
    endTime: '12:00',
    eventAddress: null,
    status: 'scheduled',
    volunteers: [],
  },
];
jest.mock('@/lib/queryClient', () => ({
  apiRequest: jest.fn(async () => mockEvents),
  queryClient: {},
}));

import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TeamAvailability from '../team-availability';

function renderPage() {
  // Users and availability slots come from the default queryFn; none needed here.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, queryFn: async () => [] } },
  });
  return render(
    <QueryClientProvider client={client}>
      <TeamAvailability />
    </QueryClientProvider>
  );
}

/**
 * Regression: the list view headed each day with new Date("YYYY-MM-DD"),
 * which is UTC midnight and lands on the previous evening in Eastern, so
 * Girl Scout Troop 25211 (Dec 2) appeared under "Tuesday, December 1".
 */
describe('Team Availability list view', () => {
  it('heads each event with its stored date, not the day before', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /list/i }));

    const troopHeading = await screen.findByRole('heading', { name: 'Wednesday, December 2, 2026' });
    expect(within(troopHeading.closest('div.p-4') as HTMLElement).getByText('Girl Scout Troop 25211', { selector: '.text-lg' })).toBeTruthy();

    const olinHeading = screen.getByRole('heading', { name: 'Thursday, December 3, 2026' });
    expect(within(olinHeading.closest('div.p-4') as HTMLElement).getByText('Olin', { selector: '.text-lg' })).toBeTruthy();

    expect(screen.queryByRole('heading', { name: /December 1, 2026/ })).toBeNull();
  });

  it('shows "Time TBD" instead of a time read from the date-only field', async () => {
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /list/i }));
    const troopHeading = await screen.findByRole('heading', { name: 'Wednesday, December 2, 2026' });
    const card = troopHeading.closest('div.p-4') as HTMLElement;
    expect(within(card).getByText('Time TBD')).toBeTruthy();
    expect(within(card).queryByText(/7:00 PM/)).toBeNull();
  });
});
