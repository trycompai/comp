jest.mock('@db', () => ({
  db: { organizationRole: { findMany: jest.fn().mockResolvedValue([]) } },
  AuditLogEntityType: { people: 'people', organization: 'organization' },
  Prisma: {},
}));

// better-auth ships ESM that jest does not transform; mirror the parts of the
// permission statement and built-in roles these tests rely on.
jest.mock('@trycompai/auth', () => {
  const all = ['create', 'read', 'update', 'delete'];
  return {
    statement: {
      app: ['read'],
      task: all,
      questionnaire: all,
      trust: all,
      pentest: all,
    },
    BUILT_IN_ROLE_PERMISSIONS: {
      owner: {
        app: ['read'],
        organization: ['read', 'update'],
        task: all,
        questionnaire: all,
        trust: all,
        pentest: all,
      },
      // No questionnaire, trust or pentest, as in packages/auth/src/permissions.ts.
      auditor: { app: ['read'], organization: ['read'], task: ['read'] },
    },
  };
});

import { withoutUnreadablePayload } from './audit-log.query';
import type { AuditLogEntityType } from '@db';
import type { AuthContext } from '../auth/types';

describe('withoutUnreadablePayload', () => {
  const row = (
    id: string,
    resource: string | undefined,
    entityType: AuditLogEntityType | null,
  ) => ({
    id,
    entityType,
    description: `Created ${id}`,
    data: {
      action: 'Created',
      ...(resource ? { resource } : {}),
      changes: { fileName: { previous: null, current: `${id}.pdf` } },
    },
  });
  // Interceptor rows name their RBAC resource; other writers (platform admin
  // `admin` rows, services writing their own rows) fall back to the record type.
  const logs = [
    row('questionnaire', 'questionnaire', 'organization'),
    row('trust', 'trust', 'trust'),
    row('task', 'task', 'task'),
    row('admin-trust', 'admin', 'trust'),
    row('admin-task', 'admin', 'task'),
    row('legacy-trust', undefined, 'trust'),
    row('legacy-task', undefined, 'task'),
    // Nothing names what this row is about: admin-only, like the org log.
    row('admin-untyped', 'admin', null),
  ];
  const visibleChanges = (result: typeof logs) =>
    result.filter((log) => 'changes' in log.data).map((log) => log.id);

  const auditor: AuthContext = {
    authType: 'session',
    organizationId: 'org_a',
    isApiKey: false,
    isPlatformAdmin: false,
    userRoles: ['auditor'],
  };
  const trustKey: AuthContext = {
    authType: 'api-key',
    organizationId: 'org_a',
    isApiKey: true,
    isPlatformAdmin: false,
    apiKeyScopes: ['app:read', 'trust:read'],
    userRoles: null,
  };

  it('hides questionnaire and trust payloads from the built-in auditor role', async () => {
    const result = await withoutUnreadablePayload({
      logs,
      authContext: auditor,
    });
    expect(visibleChanges(result)).toEqual([
      'task',
      'admin-task',
      'legacy-task',
    ]);
    // The row itself stays: who acted and what they did.
    expect(result.map((log) => log.id)).toEqual(logs.map((log) => log.id));
    expect(result[0]).toEqual({
      id: 'questionnaire',
      entityType: 'organization',
      description: null,
      data: { resource: 'questionnaire' },
    });
  });

  // Shaped like rows services write themselves: the content sits in the
  // description and in data keys other than `changes`.
  const serviceRows = [
    {
      id: 'trust-deny',
      entityType: 'trust' as AuditLogEntityType,
      description: 'Access request denied for lead@prospect.example',
      data: { requestId: 'tar_1', reason: 'Competitor' },
    },
    {
      id: 'pentest-done',
      entityType: 'pentest' as AuditLogEntityType,
      description:
        'Pentest completed for https://staging.acme.example — 3 findings, 2m',
      data: {
        action: 'pentest_completed',
        resource: 'pentest',
        permission: 'create',
        targetUrl: 'https://staging.acme.example',
        issueCount: 3,
      },
    },
  ];

  it('hides content outside `changes` and the description from the built-in auditor role', async () => {
    const result = await withoutUnreadablePayload({
      logs: serviceRows,
      authContext: auditor,
    });
    expect(result).toEqual([
      { id: 'trust-deny', entityType: 'trust', description: null, data: {} },
      {
        id: 'pentest-done',
        entityType: 'pentest',
        description: null,
        data: { resource: 'pentest', permission: 'create' },
      },
    ]);
  });

  it('keeps service-written content for a caller who can read the resource', async () => {
    const result = await withoutUnreadablePayload({
      logs: serviceRows,
      authContext: trustKey,
    });
    expect(result[0]).toEqual(serviceRows[0]);
    expect(result[1].description).toBeNull();
  });

  it('shows an API key only the payloads its scopes can read', async () => {
    const result = await withoutUnreadablePayload({
      logs,
      authContext: trustKey,
    });
    expect(visibleChanges(result)).toEqual([
      'trust',
      'admin-trust',
      'legacy-trust',
    ]);
  });

  it('denies a legacy API key without scopes', async () => {
    const result = await withoutUnreadablePayload({
      logs,
      authContext: { ...trustKey, apiKeyScopes: [] },
    });
    expect(visibleChanges(result)).toEqual([]);
  });

  it('keeps every payload for an owner', async () => {
    const owner: AuthContext = { ...auditor, userRoles: ['owner'] };
    const result = await withoutUnreadablePayload({ logs, authContext: owner });
    expect(result).toEqual(logs);
  });
});
