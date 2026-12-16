import {
  ORGANIZATION_RELATIONSHIPS,
  getOrganizationRelationship,
  getRelationshipsByOrganization,
} from '../../shared/organization-relationship';

describe('getOrganizationRelationship', () => {
  it('hosted wins over any other request (a later decline does not hide hosting history)', () => {
    expect(getOrganizationRelationship([{ status: 'declined', requestStatuses: ['completed', 'declined'] }])).toBe('hosted');
    expect(getOrganizationRelationship([{ status: 'declined' }, { status: 'new', hasHostedEvent: true }])).toBe('hosted');
    expect(getOrganizationRelationship([{ status: 'past', actualSandwichTotal: 300 }])).toBe('hosted');
  });

  it('picks the most active non-hosted status across all requests', () => {
    expect(getOrganizationRelationship([{ status: 'declined', requestStatuses: ['declined', 'scheduled'] }])).toBe('upcoming');
    expect(getOrganizationRelationship([{ status: 'stalled' }, { status: 'in_process' }])).toBe('in_progress');
    expect(getOrganizationRelationship([{ status: 'cancelled' }, { status: 'standby' }])).toBe('standby');
    expect(getOrganizationRelationship([{ status: 'declined' }, { status: 'stalled' }])).toBe('stalled');
    expect(getOrganizationRelationship([{ status: 'declined' }, { status: 'cancelled' }])).toBe('cancelled');
    expect(getOrganizationRelationship([{ status: 'declined' }])).toBe('declined');
    expect(getOrganizationRelationship([{ status: 'non_event' }])).toBe('non_event');
    expect(getOrganizationRelationship([{ status: 'past' }])).toBe('date_passed');
    expect(getOrganizationRelationship([{ status: 'rescheduled' }])).toBe('upcoming');
  });

  it('unknown or blank statuses are "other"', () => {
    expect(getOrganizationRelationship([{ status: 'postponed' }])).toBe('other');
    expect(getOrganizationRelationship([{ status: '' }])).toBe('other');
    expect(getOrganizationRelationship([])).toBe('other');
  });

  it('every relationship has a label and description', () => {
    for (const r of ORGANIZATION_RELATIONSHIPS) {
      expect(r.label).toBeTruthy();
      expect(r.description).toBeTruthy();
    }
  });
});

describe('getRelationshipsByOrganization', () => {
  it('gives exactly one relationship per organization, so counts add up to the total', () => {
    const entries = [
      { organizationName: 'Acme', status: 'declined' },
      { organizationName: 'Acme', status: 'completed' },
      { organizationName: 'Beta School', status: 'declined' },
      { organizationName: 'Beta School', status: 'cancelled' },
      { organizationName: 'Gamma Church', status: 'new' },
    ];
    const map = getRelationshipsByOrganization(entries);
    expect(map.size).toBe(3);
    expect(map.get('Acme')).toBe('hosted');
    expect(map.get('Beta School')).toBe('cancelled');
    expect(map.get('Gamma Church')).toBe('in_progress');
  });
});
