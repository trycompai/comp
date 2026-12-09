const findMany = jest.fn();
const findFirst = jest.fn();

jest.mock('@db', () => ({
  db: {
    risk: {
      findMany: (...a: unknown[]) => findMany(...a),
      findFirst: (...a: unknown[]) => findFirst(...a),
      count: jest.fn().mockResolvedValue(0),
    },
  },
  Prisma: { QueryMode: { insensitive: 'insensitive' } },
}));

import { RisksService } from './risks.service';

const DISPLAY_ONLY = {
  select: {
    id: true,
    user: { select: { id: true, name: true, email: true, image: true } },
  },
};

describe('RisksService assignee fields', () => {
  const service = new RisksService();

  beforeEach(() => jest.clearAllMocks());

  it('lists risks with assignee display fields only', async () => {
    findMany.mockResolvedValue([]);
    await service.findAllByOrganization('org_1');
    expect(findMany.mock.calls[0][0].include.assignee).toEqual(DISPLAY_ONLY);
  });

  it('reads one risk without full Member or User rows', async () => {
    findFirst.mockResolvedValue({ id: 'rsk_1', title: 'R' });
    await service.findById('rsk_1', 'org_1');
    expect(findFirst.mock.calls[0][0].include.assignee).toEqual(DISPLAY_ONLY);
  });
});
