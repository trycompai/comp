import { ForbiddenException } from '@nestjs/common';
import type { AuthContext } from '@/auth/types';

const findOrganizationMock = jest.fn();
jest.mock('@db', () => ({
  db: {
    organization: {
      findUnique: (...args: unknown[]) => findOrganizationMock(...args),
    },
  },
}));

const resolveRolePermissionsMock = jest.fn();
jest.mock('../auth/app-access', () => ({
  resolveRolePermissions: (...args: unknown[]) =>
    resolveRolePermissionsMock(...args),
  permissionsGrant: (
    permissions: Record<string, string[]>,
    resource: string,
    action: string,
  ) => permissions[resource]?.includes(action) ?? false,
}));

import { assertCanSubmitEvidenceForm } from './evidence-form-submit-access';

const sessionAs = (roles: string[]): AuthContext => ({
  organizationId: 'org_1',
  authType: 'session',
  isApiKey: false,
  isPlatformAdmin: false,
  userId: 'usr_1',
  userRoles: roles,
});

const portalOnly = { portal: ['read', 'update'], policy: ['read'] };
const evidenceManager = { evidence: ['create', 'read', 'update', 'delete'] };

describe('assertCanSubmitEvidenceForm', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    findOrganizationMock.mockResolvedValue({
      accessRequestFormEnabled: true,
      whistleblowerReportEnabled: true,
    });
  });

  it('rejects a portal-only employee on a non-portal form', async () => {
    resolveRolePermissionsMock.mockResolvedValue(portalOnly);
    await expect(
      assertCanSubmitEvidenceForm({
        organizationId: 'org_1',
        formType: 'board-meeting',
        authContext: sessionAs(['employee']),
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects a portal-only employee on a disabled portal form', async () => {
    resolveRolePermissionsMock.mockResolvedValue(portalOnly);
    findOrganizationMock.mockResolvedValue({
      accessRequestFormEnabled: true,
      whistleblowerReportEnabled: false,
    });
    await expect(
      assertCanSubmitEvidenceForm({
        organizationId: 'org_1',
        formType: 'whistleblower-report',
        authContext: sessionAs(['contractor']),
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('allows a portal-only employee on an enabled portal form', async () => {
    resolveRolePermissionsMock.mockResolvedValue(portalOnly);
    await expect(
      assertCanSubmitEvidenceForm({
        organizationId: 'org_1',
        formType: 'access-request',
        authContext: sessionAs(['employee']),
      }),
    ).resolves.toBeUndefined();
  });

  it('allows evidence:create holders on any form', async () => {
    resolveRolePermissionsMock.mockResolvedValue(evidenceManager);
    await expect(
      assertCanSubmitEvidenceForm({
        organizationId: 'org_1',
        formType: 'board-meeting',
        authContext: sessionAs(['admin']),
      }),
    ).resolves.toBeUndefined();
    expect(findOrganizationMock).not.toHaveBeenCalled();
  });

  it('allows API keys scoped to evidence:create', async () => {
    await expect(
      assertCanSubmitEvidenceForm({
        organizationId: 'org_1',
        formType: 'board-meeting',
        authContext: {
          ...sessionAs([]),
          authType: 'api-key',
          isApiKey: true,
          apiKeyScopes: ['evidence:create'],
        },
      }),
    ).resolves.toBeUndefined();
  });
});
