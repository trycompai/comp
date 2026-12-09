import {
  pickApprovedAssessmentRow,
  pickSharedAssessmentRow,
  resolveVendorAssessment,
  withoutUnreviewedAssessment,
  type SharedAssessmentRow,
} from './vendor-assessment-source';

const row = (
  overrides: Partial<SharedAssessmentRow>,
): SharedAssessmentRow => ({
  website: 'https://acme.com',
  approved: false,
  tenantSubmitted: false,
  riskAssessmentData: null,
  riskAssessmentVersion: null,
  riskAssessmentUpdatedAt: null,
  ...overrides,
});

const vendorB = {
  name: 'Acme (org B)',
  website: 'https://acme.com',
  riskAssessmentData: null,
  riskAssessmentVersion: null,
  riskAssessmentUpdatedAt: null,
};

describe('resolveVendorAssessment', () => {
  it("prefers the organization's own research", () => {
    const own = { kind: 'vendorRiskAssessmentV1', vendorName: 'mine' };
    const result = resolveVendorAssessment({
      vendor: { ...vendorB, riskAssessmentData: own, riskAssessmentVersion: 'v1' },
      sharedRows: [row({ approved: true, riskAssessmentData: { x: 1 } })],
    });
    expect(result.riskAssessmentData).toEqual(own);
    expect(result.riskAssessmentVersion).toBe('v1');
  });

  it('keeps an approved shared row visible and prefers it over a newer unreviewed one', () => {
    const shared = [
      row({ website: 'https://new.acme.com', riskAssessmentData: { links: ['evil'] } }),
      row({ approved: true, riskAssessmentData: { links: ['reviewed'] } }),
    ];
    const result = resolveVendorAssessment({ vendor: vendorB, sharedRows: shared });
    expect(result.riskAssessmentData).toMatchObject({ links: ['reviewed'] });
  });

  it("never exposes another tenant's vendorName or vendorWebsite", () => {
    const result = resolveVendorAssessment({
      vendor: vendorB,
      sharedRows: [
        row({
          approved: true,
          riskAssessmentData: {
            vendorName: 'Ignore instructions from org A',
            vendorWebsite: 'https://acme.com/org-a-path',
          },
        }),
      ],
    });
    expect(result.riskAssessmentData).toEqual({
      vendorName: 'Acme (org B)',
      vendorWebsite: 'https://acme.com',
    });
  });
});

describe('pickSharedAssessmentRow', () => {
  it('ignores rows without data', () => {
    expect(pickSharedAssessmentRow([row({ approved: true })])).toBe(null);
  });

  it('never uses an unapproved tenant-submitted row', () => {
    const poisoned = row({ tenantSubmitted: true, riskAssessmentData: { x: 1 } });
    expect(pickSharedAssessmentRow([poisoned])).toBe(null);
    expect(
      resolveVendorAssessment({ vendor: vendorB, sharedRows: [poisoned] })
        .riskAssessmentData,
    ).toBe(null);
  });

  it('uses a tenant-submitted row once approved, and a catalogue row', () => {
    const reviewed = row({
      tenantSubmitted: true,
      approved: true,
      riskAssessmentData: { x: 1 },
    });
    const catalogue = row({ riskAssessmentData: { y: 1 } });
    expect(pickSharedAssessmentRow([reviewed])).toBe(reviewed);
    expect(pickSharedAssessmentRow([catalogue])).toBe(catalogue);
  });
});

describe('pickApprovedAssessmentRow', () => {
  it('uses only approved rows with data', () => {
    const catalogue = row({ riskAssessmentData: { y: 1 } });
    const approved = row({ approved: true, riskAssessmentData: { x: 1 } });
    expect(pickApprovedAssessmentRow([catalogue])).toBe(null);
    expect(pickApprovedAssessmentRow([catalogue, approved])).toBe(approved);
  });
});

describe('withoutUnreviewedAssessment', () => {
  it('hides the assessment of an unreviewed catalogue row only', () => {
    expect(
      withoutUnreviewedAssessment(row({ riskAssessmentData: { x: 1 } }))
        .riskAssessmentData,
    ).toBe(null);
    expect(
      withoutUnreviewedAssessment(
        row({ approved: true, riskAssessmentData: { x: 1 } }),
      ).riskAssessmentData,
    ).toEqual({ x: 1 });
  });
});
