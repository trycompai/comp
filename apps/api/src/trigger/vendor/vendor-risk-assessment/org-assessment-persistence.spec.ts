import { db } from '@db';
import {
  mergeNewsIntoOrgVendorAssessment,
  persistOrgVendorAssessment,
} from './org-assessment-persistence';

jest.mock('@db', () => ({
  db: {
    vendor: { findFirst: jest.fn(), updateMany: jest.fn() },
    globalVendors: {
      update: jest.fn(),
      upsert: jest.fn(),
      create: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

const vendorFindFirst = db.vendor.findFirst as jest.Mock;
const vendorUpdateMany = db.vendor.updateMany as jest.Mock;

describe('persistOrgVendorAssessment', () => {
  beforeEach(() => jest.clearAllMocks());

  it('stores the result on the org vendor and never writes a shared row', async () => {
    vendorFindFirst.mockResolvedValue({ riskAssessmentVersion: 'v2' });

    const version = await persistOrgVendorAssessment({
      vendorId: 'vnd_a',
      organizationId: 'org_a',
      data: { kind: 'vendorRiskAssessmentV1' },
    });

    expect(version).toBe('v3');
    expect(vendorUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'vnd_a', organizationId: 'org_a' },
      }),
    );
    expect(db.globalVendors.update).not.toHaveBeenCalled();
    expect(db.globalVendors.upsert).not.toHaveBeenCalled();
    expect(db.globalVendors.create).not.toHaveBeenCalled();
    expect(db.globalVendors.updateMany).not.toHaveBeenCalled();
  });

  it('merges news into the org vendor only', async () => {
    vendorFindFirst.mockResolvedValue({
      riskAssessmentData: { kind: 'vendorRiskAssessmentV1', news: null },
    });

    await mergeNewsIntoOrgVendorAssessment({
      vendorId: 'vnd_a',
      organizationId: 'org_a',
      news: [{ title: 'n', url: null, date: null, summary: null } as never],
    });

    expect(vendorUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'vnd_a', organizationId: 'org_a' },
      }),
    );
    expect(db.globalVendors.update).not.toHaveBeenCalled();
  });
});
