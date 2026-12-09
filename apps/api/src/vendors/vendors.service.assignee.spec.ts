import { db } from '@db';
import { VendorsService } from './vendors.service';

jest.mock('@db', () => ({
  db: { vendor: { findMany: jest.fn(), findFirst: jest.fn() } },
  Prisma: { DbNull: 'DbNull' },
  TaskItemPriority: {},
  TaskItemStatus: {},
}));
jest.mock('@trigger.dev/sdk', () => ({ tasks: {} }));
jest.mock('../trigger/vendor/vendor-risk-assessment/assignee', () => ({}));
jest.mock('../risks/strategy-descriptions', () => ({}));
jest.mock('../utils/org-participation', () => ({}));

const findMany = db.vendor.findMany as jest.Mock;
const findFirst = db.vendor.findFirst as jest.Mock;

const DISPLAY_ONLY = {
  select: {
    id: true,
    user: { select: { id: true, name: true, email: true, image: true } },
  },
};

describe('VendorsService assignee fields', () => {
  beforeEach(() => jest.clearAllMocks());

  it('lists vendors with assignee display fields only', async () => {
    findMany.mockResolvedValue([]);
    await new VendorsService().findAllByOrganization('org_1');
    expect(findMany.mock.calls[0][0].include.assignee).toEqual(DISPLAY_ONLY);
  });

  it('reads one vendor without the full Member row', async () => {
    findFirst.mockResolvedValue({ id: 'vnd_1', name: 'V' });
    await new VendorsService().findById('vnd_1', 'org_1').catch(() => null);
    expect(findFirst.mock.calls[0][0].include.assignee).toEqual(DISPLAY_ONLY);
  });
});
