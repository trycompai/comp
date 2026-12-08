import {
  type ExecutionContext,
  type INestApplication,
  VersioningType,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Prisma } from '@db';
import type { Server } from 'node:http';
import request from 'supertest';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import type { AuthContext, AuthenticatedRequest } from '../auth/types';
import { ActingUserResolver } from '../auth/acting-user.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { TimelinesService } from '../timelines/timelines.service';
import { PolicyPdfRendererService } from '../trust-portal/policy-pdf-renderer.service';
import { PoliciesController } from './policies.controller';
import { PoliciesService } from './policies.service';

const mockDb = {
  policy: { findMany: jest.fn(), findFirst: jest.fn() },
  policyVersion: {
    findMany: jest.fn(),
    findUnique: jest.fn(),
    findFirst: jest.fn(),
  },
  member: { findFirst: jest.fn() },
  organizationRole: { findMany: jest.fn() },
};

jest.mock('@db', () => ({
  ...jest.requireActual('@prisma/client'),
  get db() {
    return mockDb;
  },
}));
jest.mock('@trycompai/auth', () => ({
  statement: { policy: ['read'], app: ['read'] },
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: { policy: ['read'], app: ['read'] },
    admin: { policy: ['read'], app: ['read'] },
    auditor: { policy: ['read'], app: ['read'] },
    employee: { policy: ['read'] },
    contractor: { policy: ['read'] },
  },
}));
// RBAC grants policy:read to every role in these tests; the audience gate is under test.
jest.mock('../auth/auth.server', () => ({
  auth: { api: { hasPermission: async () => ({ success: true }) } },
}));
jest.mock('@trigger.dev/sdk', () => ({ tasks: { trigger: jest.fn() } }));
jest.mock('../app/s3', () => ({
  BUCKET_NAME: 'test',
  s3Client: {},
  getSignedUrl: (_client: unknown, command: { input: { Key: string } }) =>
    Promise.resolve(`https://test.invalid/${command.input.Key}`),
}));

const policies = [
  { id: 'pol_public', visibility: 'ALL', visibleToDepartments: [] as string[] },
  { id: 'pol_eng', visibility: 'DEPARTMENT', visibleToDepartments: ['eng'] },
  { id: 'pol_hr', visibility: 'DEPARTMENT', visibleToDepartments: ['hr'] },
  { id: 'pol_draft', visibility: 'ALL', visibleToDepartments: [] as string[] },
].map((policy) => ({
  ...policy,
  organizationId: 'org_test',
  name: policy.id,
  description: null,
  status: policy.id === 'pol_draft' ? 'draft' : 'published',
  isArchived: false,
  archivedAt: null,
  content: [`body:${policy.id}`],
  draftContent: [`draft:${policy.id}`],
  pdfUrl: `working-${policy.id}.pdf`,
  currentVersionId: `pv_${policy.id}`,
  pendingVersionId: `pending_${policy.id}`,
  currentVersion: {
    id: `pv_${policy.id}`,
    content: [`published:${policy.id}`],
    pdfUrl: `published-${policy.id}.pdf`,
    version: 1,
  },
}));

type PolicyRow = (typeof policies)[number];

function inAudience({
  row,
  where,
}: {
  row: PolicyRow;
  where: Prisma.PolicyWhereInput;
}): boolean {
  if (where.organizationId && row.organizationId !== where.organizationId)
    return false;
  if (where.status && row.status !== where.status) return false;
  if (typeof where.id === 'string' && row.id !== where.id) return false;
  if (where.id && typeof where.id === 'object' && Array.isArray(where.id.in))
    if (!where.id.in.includes(row.id)) return false;
  if (!where.OR) return true;
  return where.OR.some((clause) => {
    if (clause.visibility !== row.visibility) return false;
    const filter = clause.visibleToDepartments;
    if (!filter || Array.isArray(filter)) return true;
    return typeof filter.has === 'string'
      ? row.visibleToDepartments.includes(filter.has)
      : true;
  });
}

function pick(row: PolicyRow, select?: Record<string, unknown> | null) {
  if (!select) return row;
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => select[key]),
  );
}

describe('policy read audience authorization (HTTP)', () => {
  let app: INestApplication<Server>;
  let role: string;
  let caller: AuthContext & Pick<AuthenticatedRequest, 'isMcpOAuth'>;
  const previousBucket = process.env.APP_AWS_BUCKET_NAME;

  beforeAll(async () => {
    process.env.APP_AWS_BUCKET_NAME = 'test-bucket';
    const module = await Test.createTestingModule({
      controllers: [PoliciesController],
      providers: [
        PoliciesService,
        { provide: ActingUserResolver, useValue: {} },
        { provide: AttachmentsService, useValue: {} },
        { provide: PolicyPdfRendererService, useValue: {} },
        { provide: TimelinesService, useValue: {} },
      ],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          Object.assign(context.switchToHttp().getRequest(), caller);
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    app.enableVersioning({ type: VersioningType.URI });
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    if (previousBucket === undefined) delete process.env.APP_AWS_BUCKET_NAME;
    else process.env.APP_AWS_BUCKET_NAME = previousBucket;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    role = 'employee';
    caller = {
      organizationId: 'org_test',
      authType: 'session',
      isApiKey: false,
      isPlatformAdmin: false,
      userId: 'usr_reader',
      userRoles: [role],
    };
    mockDb.member.findFirst.mockImplementation(() => ({
      id: 'mem_reader',
      department: 'eng',
      role,
    }));
    mockDb.organizationRole.findMany.mockResolvedValue([]);
    mockDb.policy.findMany.mockImplementation(
      ({ where, select }: Prisma.PolicyFindManyArgs) =>
        policies
          .filter((row) => inAudience({ row, where: where ?? {} }))
          .map((row) => pick(row, select)),
    );
    mockDb.policy.findFirst.mockImplementation(
      ({ where, select }: Prisma.PolicyFindFirstArgs) => {
        const row = policies.find((p) => inAudience({ row: p, where: where ?? {} }));
        return row ? pick(row, select) : null;
      },
    );
    mockDb.policyVersion.findMany.mockImplementation(
      ({ where }: Prisma.PolicyVersionFindManyArgs) =>
        ['pv', 'pending', 'old'].map((prefix) => ({
          id: `${prefix}_${String(where?.policyId)}`,
          policyId: where?.policyId,
        })),
    );
    mockDb.policyVersion.findUnique.mockImplementation(
      ({ where }: Prisma.PolicyVersionFindUniqueArgs) => ({
        id: where.id,
        policyId: String(where.id).replace(/^[a-z]+_/, ''),
        content: [`version:${String(where.id)}`],
      }),
    );
    mockDb.policyVersion.findFirst.mockImplementation(
      ({ where }: Prisma.PolicyVersionFindFirstArgs) => ({
        pdfUrl: `${String(where?.id)}.pdf`,
      }),
    );
  });

  const get = (path: string) =>
    request(app.getHttpServer())
      .get(`/v1/policies${path}`)
      .set('cookie', 'session=test');

  it.each(['employee', 'contractor'])(
    'gives a portal-only %s only published in-audience policies without drafts',
    async (memberRole) => {
      role = memberRole;
      for (const suffix of ['', '?excludeContent=true', '?includeArchived=true']) {
        const res = await get(suffix).expect(200);
        expect(res.body.data.map((p: { id: string }) => p.id)).toEqual([
          'pol_public',
          'pol_eng',
        ]);
        expect(JSON.stringify(res.body)).not.toContain('draft:');
        expect(JSON.stringify(res.body)).not.toContain('pending_');
      }
      const listed = (await get('').expect(200)).body.data;
      expect(listed[1]).toMatchObject({
        content: ['published:pol_eng'],
        draftContent: [],
        pdfUrl: 'published-pol_eng.pdf',
        pendingVersionId: null,
      });

      const detail = (await get('/pol_eng').expect(200)).body;
      expect(detail).toMatchObject({
        content: ['published:pol_eng'],
        draftContent: [],
        pendingVersionId: null,
      });

      for (const id of ['pol_hr', 'pol_draft']) {
        for (const suffix of [
          '',
          '/versions',
          `/versions/pv_${id}`,
          '/pdf/signed-url',
          '/pdf-url',
        ]) {
          const res = await get(`/${id}${suffix}`).expect(404);
          expect(JSON.stringify(res.body)).not.toContain('body:');
        }
      }

      const versions = (await get('/pol_eng/versions').expect(200)).body.data;
      expect(versions.versions.map((v: { id: string }) => v.id)).toEqual([
        'pv_pol_eng',
      ]);
      expect(versions.pendingVersionId).toBeNull();
      await get('/pol_eng/versions/pending_pol_eng').expect(404);
      await get('/pol_eng/versions/pv_pol_eng').expect(200);
      await get('/pol_eng/pdf-url?versionId=pending_pol_eng').expect(404);
      await get('/pol_eng/pdf/signed-url?versionId=old_pol_eng').expect(404);
      expect((await get('/pol_eng/pdf-url').expect(200)).body.url).toBe(
        'https://test.invalid/published-pol_eng.pdf',
      );

      const bundle = jest
        .spyOn(app.get(PoliciesService), 'downloadAllPoliciesPdf')
        .mockResolvedValue({ downloadUrl: 'x', policyCount: 0 } as never);
      await get('/download-all').expect(200);
      expect(bundle).toHaveBeenLastCalledWith('org_test', ['pol_public', 'pol_eng']);
      await get('/download-all?policyIds=pol_hr').expect(200);
      expect(bundle).toHaveBeenLastCalledWith('org_test', []);
      bundle.mockRestore();
    },
  );

  it.each(['admin', 'owner', 'auditor'])(
    'keeps the full org view for app user %s',
    async (memberRole) => {
      role = memberRole;
      const res = await get('').expect(200);
      expect(res.body.data.map((p: { id: string }) => p.id)).toEqual([
        'pol_public',
        'pol_eng',
        'pol_hr',
        'pol_draft',
      ]);
      expect(res.body.data[0].draftContent).toEqual(['draft:pol_public']);
      const detail = (await get('/pol_hr').expect(200)).body;
      expect(detail.draftContent).toEqual(['draft:pol_hr']);
      expect(detail.pendingVersionId).toBe('pending_pol_hr');
      const versions = (await get('/pol_hr/versions').expect(200)).body.data;
      expect(versions.versions).toHaveLength(3);
      await get('/pol_hr/versions/pending_pol_hr').expect(200);
    },
  );

  it('fails closed without an active membership', async () => {
    mockDb.member.findFirst.mockResolvedValue(null);
    await get('').expect(403);
    await get('/pol_public').expect(403);
  });

  it('keeps org-level access for API keys', async () => {
    caller.isApiKey = true;
    caller.authType = 'api-key';
    caller.userId = undefined;
    caller.apiKeyScopes = ['policy:read'];
    await get('/pol_hr').expect(200);
  });

  it('keeps the member audience for MCP OAuth callers', async () => {
    caller.isMcpOAuth = true;
    caller.isPlatformAdmin = true;
    await get('/pol_hr').expect(404);
  });
});
