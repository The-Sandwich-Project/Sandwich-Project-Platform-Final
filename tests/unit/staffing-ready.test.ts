import { isReadyForStaffing } from '../../server/utils/staffing-ready';

const TODAY = '2026-11-30';
const complete = {
  status: 'scheduled',
  scheduledEventDate: '2026-12-02T00:00:00.000Z',
  eventStartTime: '10:00',
  eventAddress: '123 Peachtree St, Atlanta, GA',
  estimatedSandwichCount: 300,
  sandwichTypes: [{ type: 'turkey', quantity: 300 }],
};

describe('isReadyForStaffing', () => {
  it('scheduled, upcoming, details complete → ready', () => {
    expect(isReadyForStaffing(complete, TODAY)).toBe(true);
  });

  it('today counts', () => {
    expect(isReadyForStaffing({ ...complete, scheduledEventDate: '2026-11-30T00:00:00.000Z' }, TODAY)).toBe(true);
  });

  it('past dates are not ready', () => {
    expect(isReadyForStaffing({ ...complete, scheduledEventDate: '2026-11-29T00:00:00.000Z' }, TODAY)).toBe(false);
  });

  it.each(['new', 'in_process', 'standby', 'completed'])('%s is not ready', (status) => {
    expect(isReadyForStaffing({ ...complete, status }, TODAY)).toBe(false);
  });

  it('missing time → not ready', () => {
    expect(isReadyForStaffing({ ...complete, eventStartTime: null } as any, TODAY)).toBe(false);
  });

  it('missing address → not ready', () => {
    expect(isReadyForStaffing({ ...complete, eventAddress: '' }, TODAY)).toBe(false);
  });

  it('missing sandwich types → not ready', () => {
    expect(isReadyForStaffing({ ...complete, sandwichTypes: null } as any, TODAY)).toBe(false);
  });

  it('missing sandwich count → not ready', () => {
    expect(
      isReadyForStaffing({ ...complete, estimatedSandwichCount: null, sandwichTypes: [{ type: 'turkey' }] } as any, TODAY),
    ).toBe(false);
  });
});
