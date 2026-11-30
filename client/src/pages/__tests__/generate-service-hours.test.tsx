const mockApiRequest = jest.fn();
jest.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: unknown[]) => mockApiRequest(...args),
  queryClient: {},
}));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));

import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import GenerateServiceHours from '../generate-service-hours';

function setup() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <GenerateServiceHours />
    </QueryClientProvider>
  );
}

const type = (label: string | RegExp, value: string, nth = 0) =>
  fireEvent.change(screen.getAllByLabelText(label)[nth], { target: { value } });

const generate = () => fireEvent.click(screen.getByRole('button', { name: /generate pdf/i }));

beforeEach(() => mockApiRequest.mockReset());

describe('Generate Service Hours form', () => {
  it('totals dated draft entries before they have descriptions (QA-02)', () => {
    setup();
    fireEvent.click(screen.getByRole('button', { name: /add entry/i }));
    type('Date', '2026-11-02', 0);
    type('Hours', '2.5', 0);
    type('Date', '2026-11-09', 1);
    type('Hours', '1.5', 1);
    expect(screen.getByText('4.0')).toBeInTheDocument();
  });

  it('shows no errors while typing, only after Generate is clicked', () => {
    setup();
    type('Volunteer Name *', 'Sam Rivera');
    type('Date', '2026-11-02');
    type('Hours', '2');

    expect(screen.queryByText('Add a description')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();

    generate();

    expect(mockApiRequest).not.toHaveBeenCalled();
    expect(screen.getByText('Add a description')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Finish or remove 1 entry to generate.');
    const description = screen.getByLabelText('Description');
    expect(description).toHaveAttribute('aria-invalid', 'true');
    expect(description).toHaveFocus();
  });

  it('clears each error as soon as the field is filled', () => {
    setup();
    type('Volunteer Name *', 'Sam Rivera');
    type('Date', '2026-11-02');
    type('Hours', '2');
    generate();

    type('Description', 'Sandwich prep');

    expect(screen.queryByText('Add a description')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('flags the name and the empty first row when nothing is filled in', () => {
    setup();
    generate();

    expect(screen.getByText("Add the volunteer's name")).toBeInTheDocument();
    expect(screen.getByText('Add a date')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent(
      "Add the volunteer's name and add at least one entry to generate."
    );
    expect(screen.getByLabelText('Volunteer Name *')).toHaveFocus();
  });

  it('skips completely blank rows and generates from the complete ones', async () => {
    mockApiRequest.mockResolvedValue({ pdf: '' });
    setup();
    fireEvent.click(screen.getByRole('button', { name: /add entry/i }));
    type('Volunteer Name *', 'Sam Rivera');
    type('Date', '2026-11-02', 0);
    type('Hours', '3', 0);
    type('Description', 'Sandwich prep', 0);

    generate();

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(mockApiRequest).toHaveBeenCalledWith(
      'POST',
      '/api/generate-service-hours-pdf',
      expect.objectContaining({
        serviceEntries: [{ date: '2026-11-02', hours: '3', description: 'Sandwich prep' }],
        totalHours: 3,
      })
    ));
  });
});
