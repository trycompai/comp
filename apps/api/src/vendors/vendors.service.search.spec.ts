import { db } from '@db';
import { VendorsService } from './vendors.service';

jest.mock('@db', () => ({
  db: { globalVendors: { findMany: jest.fn() } },
  Prisma: { DbNull: 'DbNull' },
  TaskItemPriority: {},
  TaskItemStatus: {},
}));
jest.mock('@trigger.dev/sdk', () => ({
  tasks: {
    trigger: jest.fn(),
    batchTrigger: jest.fn(async () => ({ batchId: 'batch_1' })),
  },
}));
jest.mock('../trigger/vendor/vendor-risk-assessment/assignee', () => ({}));
jest.mock('../risks/strategy-descriptions', () => ({}));
jest.mock('../utils/org-participation', () => ({}));

const findMany = db.globalVendors.findMany as jest.Mock;

type Row = { website: string; tenantSubmitted: boolean; approved: boolean };

/** Applies the `where` the service sends the way Postgres would. */
function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === 'AND') {
      return (value as Record<string, unknown>[]).every((w) => matches(row, w));
    }
    if (key === 'OR') {
      return (value as Record<string, unknown>[]).some((w) => matches(row, w));
    }
    if (key === 'tenantSubmitted' || key === 'approved') {
      return row[key] === value;
    }
    return true;
  });
}

describe('VendorsService.searchGlobal over tenant-submitted rows', () => {
  const rows: Row[] = [
    { website: 'https://attacker.example', tenantSubmitted: true, approved: false },
    { website: 'https://reviewed.example', tenantSubmitted: true, approved: true },
    { website: 'https://curated.example', tenantSubmitted: false, approved: false },
  ];

  beforeEach(() => {
    findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((row) => matches(row, where)),
    );
  });

  it.each(['git', ''])(
    'hides unapproved tenant-submitted rows (query %p)',
    async (query) => {
      const { vendors } = await new VendorsService().searchGlobal(query);

      expect(vendors.map((v) => v.website).sort()).toEqual([
        'https://curated.example',
        'https://reviewed.example',
      ]);
    },
  );
});

describe('VendorsService.triggerVendorRiskAssessments skip check', () => {
  it("still researches when only another tenant's unapproved row has data", async () => {
    const rows: Row[] = [
      { website: 'https://acme.com', tenantSubmitted: true, approved: false },
    ];
    findMany.mockImplementation(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter((row) => matches(row, where)),
    );

    const result = await new VendorsService().triggerVendorRiskAssessments({
      organizationId: 'org_b',
      withResearch: false,
      vendors: [
        { vendorId: 'vnd_b', vendorName: 'Acme', vendorWebsite: 'https://acme.com' },
      ],
    });

    expect(result.triggered).toBe(1);
  });
});
