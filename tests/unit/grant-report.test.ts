import { participation } from '../../client/src/lib/grant-report';
import { yearPeriod, type GroupEventActivity } from '../../shared/group-event-metrics';

jest.mock('../../client/src/lib/logger', () => ({ logger: {} }));

it('includes generic group activity in recorded output but excludes it from organization counts', () => {
  const activity: GroupEventActivity[] = [
    { day: '2025-03-01', organization: 'Groups', sandwiches: 100, source: 'collection', completed: false },
    { day: '2025-04-01', organization: 'Acme', sandwiches: 200, source: 'collection', completed: false },
    { day: '2026-03-01', organization: ' groups ', sandwiches: 300, source: 'collection', completed: false },
    { day: '2026-04-01', organization: 'Acme', sandwiches: 400, source: 'collection', completed: false },
    { day: '2026-05-01', organization: 'Unnamed Groups', sandwiches: 500, source: 'collection', completed: false },
    { day: '2026-06-01', organization: 'Group', sandwiches: 600, source: 'collection', completed: false },
  ];
  const asOf = '2026-12-01';

  expect(participation(activity, null, asOf)).toMatchObject({
    events: 6,
    recordedOutputs: 6,
    average: 350,
    organizations: 1,
    repeat: 1,
    multiyear: 1,
  });
  expect(participation(activity, yearPeriod(2026, 'calendar'), asOf)).toMatchObject({
    events: 4,
    fromCollectionsOnly: 4,
    organizations: 1,
    returning: 1,
  });
});
