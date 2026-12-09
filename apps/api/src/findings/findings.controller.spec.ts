import { ForbiddenException } from '@nestjs/common';
import type { AuthContext, AuthenticatedRequest } from '../auth/types';

jest.mock('@trycompai/company', () => ({
  toDbEvidenceFormType: (v: string) => v,
  toExternalEvidenceFormType: (v: string | null) => v,
}));
jest.mock('@/evidence-forms/evidence-forms.definitions', () => ({
  evidenceFormTypeSchema: { options: [] },
}));
jest.mock('../auth/hybrid-auth.guard', () => ({ HybridAuthGuard: class {} }));
jest.mock('../auth/permission.guard', () => ({ PermissionGuard: class {} }));
jest.mock('../auth/acting-user.service', () => ({
  ActingUserResolver: class {},
}));
jest.mock('../auth/app-access', () => ({
  permissionsGrant: jest.fn(),
  resolveRolePermissions: jest.fn(),
}));
jest.mock('../auth/service-token.config', () => ({
  resolveServiceByName: jest.fn(),
}));
jest.mock('../roles/roles.service', () => ({ RolesService: class {} }));
jest.mock('../timelines/timelines.service', () => ({
  TimelinesService: jest.fn(),
}));
jest.mock('../frameworks/frameworks-timeline.helper', () => ({
  checkAutoCompletePhases: jest.fn().mockResolvedValue(undefined),
}));

const mockDb = {
  member: { findFirst: jest.fn() },
  user: { findUnique: jest.fn() },
  finding: { findFirst: jest.fn(), update: jest.fn() },
};

jest.mock('@db', () => ({
  db: mockDb,
  EvidenceFormType: {},
  FindingArea: {},
  FindingSeverity: { low: 'low', high: 'high' },
  FindingStatus: {
    open: 'open',
    ready_for_review: 'ready_for_review',
    needs_revision: 'needs_revision',
    closed: 'closed',
  },
  FindingType: { soc2: 'soc2', iso27001: 'iso27001' },
}));

import { FindingsController } from './findings.controller';
import { FindingsService } from './findings.service';

const ORG = 'org_1';
const FINDING = {
  id: 'fnd_1',
  status: 'open',
  type: 'soc2',
  content: 'Original',
  evidenceFormType: null,
};

function apiKeyContext(scopes: string[]): AuthContext {
  return {
    organizationId: ORG,
    authType: 'api-key',
    isApiKey: true,
    isServiceToken: false,
    isPlatformAdmin: false,
    apiKeyScopes: scopes,
    userRoles: null,
  } as AuthContext;
}

describe('FindingsController.updateFinding with API keys', () => {
  const audit = {
    logFindingStatusChanged: jest.fn(),
    logFindingTypeChanged: jest.fn(),
    logFindingContentUpdated: jest.fn(),
  };
  const notifier = { notifyStatusChanged: jest.fn() };
  const service = new FindingsService(
    audit as never,
    notifier as never,
    {} as never,
  );
  const actingUser = {
    resolve: jest.fn().mockResolvedValue({
      userId: 'usr_creator',
      memberId: 'mem_creator',
      source: 'api-key-creator',
    }),
  };
  const controller = new FindingsController(
    service,
    {} as never,
    actingUser as never,
  );
  const req = { isApiKey: true } as AuthenticatedRequest;

  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.finding.findFirst.mockResolvedValue(FINDING);
    mockDb.finding.update.mockImplementation(({ data }) =>
      Promise.resolve({ ...FINDING, ...data }),
    );
    mockDb.user.findUnique.mockResolvedValue({ name: 'Creator' });
  });

  it('lets a finding:update key change status and severity, attributed to the acting user', async () => {
    const result = await controller.updateFinding(
      'fnd_1',
      { status: 'ready_for_review', severity: 'high' } as never,
      apiKeyContext(['finding:update']),
      req,
    );

    expect(result).toMatchObject({ status: 'ready_for_review', severity: 'high' });
    expect(actingUser.resolve).toHaveBeenCalledWith(req, ORG);
    expect(audit.logFindingStatusChanged).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'usr_creator', memberId: 'mem_creator' }),
    );
  });

  it.each([{ content: 'Changed' }, { type: 'iso27001' }])(
    'refuses a finding:update key changing %o',
    async (dto) => {
      await expect(
        controller.updateFinding(
          'fnd_1',
          dto as never,
          apiKeyContext(['finding:update']),
          req,
        ),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(mockDb.finding.update).not.toHaveBeenCalled();
    },
  );

  it('lets a key with finding:create change content', async () => {
    const result = await controller.updateFinding(
      'fnd_1',
      { content: 'Changed' } as never,
      apiKeyContext(['finding:update', 'finding:create']),
      req,
    );

    expect(result).toMatchObject({ content: 'Changed' });
  });
});
