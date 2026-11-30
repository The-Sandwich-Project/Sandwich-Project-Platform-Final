import React from 'react';
import { render, screen } from '@testing-library/react';
import { NeedsReviewDates } from '../form-sections/NeedsReviewDates';

describe('NeedsReviewDates (edit form header)', () => {
  it('shows received and originally requested dates for a needs-review status', () => {
    render(
      <NeedsReviewDates
        status="contact_completed"
        createdAt="2026-11-04T02:30:00.000Z" // 9:30pm Nov 3 Eastern
        desiredEventDate="2026-12-02T00:00:00.000Z" // date-only
      />
    );
    const text = screen.getByTestId('needs-review-dates').textContent;
    expect(text).toContain('Received Nov 3, 2026');
    expect(text).toContain('Originally requested Dec 2, 2026');
  });

  it('says so when there is no requested date', () => {
    render(<NeedsReviewDates status="" createdAt="2026-11-04T15:00:00.000Z" desiredEventDate={null} />);
    expect(screen.getByTestId('needs-review-dates').textContent).toContain('Originally requested no date on file');
  });

  it('renders nothing for a current status', () => {
    const { container } = render(
      <NeedsReviewDates status="in_process" createdAt="2026-11-04T15:00:00.000Z" desiredEventDate="2026-12-02T00:00:00.000Z" />
    );
    expect(container.innerHTML).toBe('');
  });
});
