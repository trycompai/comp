import { ControlsService } from './controls.service';
import { syncDirectLinksToCustomFrameworks } from './sync-custom-framework-links';

jest.mock('../auth/auth.server', () => ({ auth: { api: { getSession: jest.fn() } } }));
jest.mock('@trycompai/auth', () => ({ statement: {}, BUILT_IN_ROLE_PERMISSIONS: {} }));

const mockDb = {
  control: { findMany: jest.fn(), count: jest.fn(), findUnique: jest.fn() },
  frameworkInstance: { count: jest.fn() },
  requirementMap: { findMany: jest.fn() },
  frameworkControlPolicyLink: { createMany: jest.fn() },
  frameworkControlTaskLink: { createMany: jest.fn() },
  frameworkControlDocumentTypeLink: { createMany: jest.fn() },
};

jest.mock('@db', () => ({
  db: new Proxy(
    {},
    {
      get(_target, prop: string) {
        return mockDb[prop as keyof typeof mockDb] ?? {};
      },
    },
  ),
  EvidenceFormType: {},
  Prisma: { QueryMode: { insensitive: 'insensitive' } },
}));

const ORG = 'org_mine';

beforeEach(() => jest.clearAllMocks());

describe('control.policies reads are limited to the caller org', () => {
  it('list include filters policies by organizationId', async () => {
    mockDb.control.findMany.mockResolvedValue([]);
    mockDb.control.count.mockResolvedValue(0);
    await new ControlsService().findAll(ORG, { page: 1, perPage: 10 });
    const arg = mockDb.control.findMany.mock.calls[0][0];
    expect(arg.include.policies.where).toMatchObject({ organizationId: ORG });
  });

  it('detail include filters policies by organizationId', async () => {
    mockDb.control.findUnique.mockResolvedValue(null);
    await new ControlsService().findOne('ctl_1', ORG).catch(() => undefined);
    const arg = mockDb.control.findUnique.mock.calls[0][0];
    expect(arg.include.policies.where).toMatchObject({ organizationId: ORG });
  });

  it('syncDirectLinksToCustomFrameworks propagates only own-org policies', async () => {
    mockDb.frameworkInstance.count.mockResolvedValue(1);
    mockDb.requirementMap.findMany.mockResolvedValue([{ frameworkInstanceId: 'fi_1' }]);
    mockDb.control.findUnique.mockResolvedValue(null);
    await syncDirectLinksToCustomFrameworks({
      controlId: 'ctl_1',
      organizationId: ORG,
      client: mockDb as unknown as Parameters<
        typeof syncDirectLinksToCustomFrameworks
      >[0]['client'],
    });
    const arg = mockDb.control.findUnique.mock.calls[0][0];
    expect(arg.include.policies.where).toEqual({ archivedAt: null, organizationId: ORG });
  });
});
