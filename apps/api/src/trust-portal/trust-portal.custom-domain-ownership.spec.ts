import { BadRequestException } from '@nestjs/common';
import * as dns from 'node:dns';
import { TrustPortalService } from './trust-portal.service';

type TrustRow = {
  organizationId: string;
  domain: string | null;
  domainVerified: boolean;
  domainClaimed: boolean;
  isVercelDomain?: boolean;
  vercelVerification?: string | null;
  status?: string;
};

type TrustWhere = {
  organizationId?: string | { not: string };
  domain?: string;
  domainVerified?: boolean;
};

// A small in-memory trust table so ownership checks run against real rows.
const mockRows = new Map<string, TrustRow>();

const mockMatches = (row: TrustRow, where: TrustWhere): boolean => {
  if (typeof where.organizationId === 'string') {
    if (row.organizationId !== where.organizationId) return false;
  } else if (where.organizationId?.not === row.organizationId) {
    return false;
  }
  if (where.domain !== undefined && row.domain !== where.domain) return false;
  if (
    where.domainVerified !== undefined &&
    row.domainVerified !== where.domainVerified
  ) {
    return false;
  }
  return true;
};

jest.mock('@db', () => ({
  db: {
    trust: {
      findUnique: jest.fn(
        async ({ where }: { where: { organizationId: string } }) =>
          mockRows.get(where.organizationId) ?? null,
      ),
      findFirst: jest.fn(
        async ({ where }: { where: TrustWhere }) =>
          [...mockRows.values()].find((row) => mockMatches(row, where)) ??
          null,
      ),
      update: jest.fn(
        async ({
          where,
          data,
        }: {
          where: { organizationId: string };
          data: Partial<TrustRow>;
        }) => {
          const row = mockRows.get(where.organizationId);
          if (row) Object.assign(row, data);
          return row;
        },
      ),
      updateMany: jest.fn(
        async ({
          where,
          data,
        }: {
          where: TrustWhere;
          data: Partial<TrustRow>;
        }) => {
          const hits = [...mockRows.values()].filter((row) =>
            mockMatches(row, where),
          );
          hits.forEach((row) => Object.assign(row, data));
          return { count: hits.length };
        },
      ),
      upsert: jest.fn(
        async ({
          where,
          update,
          create,
        }: {
          where: { organizationId: string };
          update: Partial<TrustRow>;
          create: TrustRow;
        }) => {
          const row = mockRows.get(where.organizationId);
          if (row) Object.assign(row, update);
          else mockRows.set(where.organizationId, { ...create });
          return mockRows.get(where.organizationId);
        },
      ),
    },
  },
  Prisma: {},
  TrustFramework: {},
}));

jest.mock('../app/s3', () => ({
  APP_AWS_ORG_ASSETS_BUCKET: 'org-assets',
  getSignedUrl: jest.fn(),
  s3Client: { send: jest.fn() },
}));

const row = (overrides: Partial<TrustRow> & { organizationId: string }) =>
  mockRows.set(overrides.organizationId, {
    domain: null,
    domainVerified: false,
    domainClaimed: false,
    ...overrides,
  });

describe('TrustPortalService custom domain ownership', () => {
  const previousEnv = {
    projectId: process.env.TRUST_PORTAL_PROJECT_ID,
    teamId: process.env.VERCEL_TEAM_ID,
  };
  let fetchSpy: jest.SpiedFunction<typeof fetch>;
  let resolveSpy: jest.SpiedFunction<typeof dns.promises.resolve>;
  let service: TrustPortalService;
  let txtRecords: Record<string, string[][]>;
  let projectDomains: string[];

  const calls = () =>
    fetchSpy.mock.calls.map(
      ([url, init]) => `${init?.method ?? 'GET'} ${new URL(String(url)).pathname}`,
    );
  const deletes = () => calls().filter((c) => c.startsWith('DELETE'));

  beforeAll(() => {
    process.env.TRUST_PORTAL_PROJECT_ID = 'project_1';
    process.env.VERCEL_TEAM_ID = 'team_1';
    fetchSpy = jest.spyOn(globalThis, 'fetch');
    resolveSpy = jest.spyOn(dns.promises, 'resolve');
    service = new TrustPortalService();
  });

  beforeEach(() => {
    mockRows.clear();
    jest.clearAllMocks();
    txtRecords = {};
    projectDomains = [];
    resolveSpy.mockImplementation((async (host: string, rrtype: string) =>
      rrtype === 'TXT' ? (txtRecords[host] ?? []) : []) as never);
    fetchSpy.mockImplementation(async (url, init) => {
      const { pathname } = new URL(String(url));
      const method = init?.method ?? 'GET';
      if (method === 'GET' && pathname.endsWith('/domains')) {
        return Response.json({
          domains: projectDomains.map((name) => ({ name })),
        });
      }
      if (method === 'POST' && pathname.endsWith('/domains')) {
        return Response.json({ name: 'x', verified: true });
      }
      return Response.json({ name: 'x', verified: true });
    });
  });

  afterAll(() => {
    fetchSpy.mockRestore();
    resolveSpy.mockRestore();
    process.env.TRUST_PORTAL_PROJECT_ID = previousEnv.projectId;
    process.env.VERCEL_TEAM_ID = previousEnv.teamId;
  });

  it.each(['trust.inc', 'acme.trust.inc', 'app.trycomp.ai', 'x.vercel.app'])(
    'rejects the reserved platform hostname %s before calling the provider',
    async (domain) => {
      await expect(
        service.addCustomDomain('org_1', domain),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it('never deletes an unclaimed previous domain when switching', async () => {
    row({ organizationId: 'org_1', domain: 'portal.victim.com' });

    await service.addCustomDomain('org_1', 'new.example.com');

    expect(deletes()).toEqual([]);
    expect(mockRows.get('org_1')).toMatchObject({
      domain: 'new.example.com',
      domainClaimed: true,
    });
  });

  it('still removes a claimed previous domain when switching', async () => {
    row({
      organizationId: 'org_1',
      domain: 'old.example.com',
      domainVerified: true,
      domainClaimed: true,
    });

    await service.addCustomDomain('org_1', 'new.example.com');

    expect(deletes()).toEqual([
      'DELETE /v9/projects/project_1/domains/old.example.com',
    ]);
  });

  it('keeps the working domain when the new domain fails the claim checks', async () => {
    row({
      organizationId: 'org_1',
      domain: 'old.example.com',
      domainVerified: true,
      domainClaimed: true,
    });
    projectDomains = ['www.platform.example'];

    const result = await service.addCustomDomain(
      'org_1',
      'www.platform.example',
    );

    expect(result).toMatchObject({ success: false });
    expect(deletes()).toEqual([]);
    expect(mockRows.get('org_1')).toMatchObject({
      domain: 'old.example.com',
      domainVerified: true,
      domainClaimed: true,
    });
  });

  it('keeps the working domain when Vercel refuses the new domain', async () => {
    row({
      organizationId: 'org_1',
      domain: 'old.example.com',
      domainVerified: true,
      domainClaimed: true,
    });
    fetchSpy.mockImplementation(async (url, init) => {
      const { pathname } = new URL(String(url));
      if (init?.method === 'POST') {
        return Response.json({ error: { code: 'bad' } }, { status: 400 });
      }
      return pathname.endsWith('/domains')
        ? Response.json({ domains: [] })
        : Response.json({ name: 'x', verified: true });
    });

    await expect(
      service.addCustomDomain('org_1', 'new.example.com'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(deletes()).toEqual([]);
    expect(mockRows.get('org_1')?.domain).toBe('old.example.com');
  });

  it('never deletes a reserved hostname recorded as the previous domain', async () => {
    row({ organizationId: 'org_1', domain: 'trust.inc', domainClaimed: true });

    await service.addCustomDomain('org_1', 'new.example.com');

    expect(deletes()).toEqual([]);
  });

  it('refuses an unreferenced project domain without DNS proof', async () => {
    projectDomains = ['www.platform.example'];

    const result = await service.addCustomDomain(
      'org_1',
      'www.platform.example',
    );

    expect(result).toMatchObject({ success: false });
    expect(mockRows.get('org_1')).toBeUndefined();
  });

  it('lets an organization claim a project domain it proves it controls', async () => {
    projectDomains = ['www.platform.example'];
    txtRecords['platform.example'] = [['compai-domain-verification=org_1']];

    await expect(
      service.addCustomDomain('org_1', 'www.platform.example'),
    ).resolves.toMatchObject({ success: true });
    expect(mockRows.get('org_1')?.domainClaimed).toBe(true);
  });

  it('does not accept another organization’s verification record', async () => {
    projectDomains = ['www.platform.example'];
    txtRecords['platform.example'] = [['compai-domain-verification=org_2']];

    await expect(
      service.addCustomDomain('org_1', 'www.platform.example'),
    ).resolves.toMatchObject({ success: false });
  });

  it('keeps an unclaimed legacy domain usable for its current organization', async () => {
    row({ organizationId: 'org_1', domain: 'acme.example' });
    projectDomains = ['acme.example'];

    await expect(
      service.addCustomDomain('org_1', 'acme.example'),
    ).resolves.toMatchObject({ success: true });
    expect(mockRows.get('org_1')?.domainClaimed).toBe(false);
  });

  it('an unverified claim does not block another organization', async () => {
    row({ organizationId: 'org_a', domain: 'shop.acme.com', domainClaimed: true });
    projectDomains = ['shop.acme.com'];
    txtRecords['acme.com'] = [['compai-domain-verification=org_b']];

    await expect(
      service.addCustomDomain('org_b', 'shop.acme.com'),
    ).resolves.toMatchObject({ success: true });
    expect(deletes()).toEqual([]);
  });

  it('a verified claim still blocks another organization', async () => {
    row({
      organizationId: 'org_a',
      domain: 'shop.acme.com',
      domainVerified: true,
      domainClaimed: true,
    });
    projectDomains = ['shop.acme.com'];
    txtRecords['acme.com'] = [['compai-domain-verification=org_b']];

    await expect(
      service.addCustomDomain('org_b', 'shop.acme.com'),
    ).resolves.toEqual({
      success: false,
      error: 'Domain is already in use by another organization',
    });
  });

  it('a pending claim does not delete a domain another organization now uses', async () => {
    row({ organizationId: 'org_a', domain: 'shop.acme.com', domainClaimed: true });
    row({
      organizationId: 'org_b',
      domain: 'shop.acme.com',
      domainVerified: true,
      domainClaimed: true,
    });

    await service.addCustomDomain('org_a', 'other.example.com');

    expect(deletes()).toEqual([]);
  });

  it('verification claims the domain and releases other pending claims', async () => {
    row({ organizationId: 'org_a', domain: 'shop.acme.com', domainClaimed: true });
    row({ organizationId: 'org_b', domain: 'shop.acme.com' });
    resolveSpy.mockImplementation((async (host: string, rrtype: string) => {
      if (rrtype === 'CNAME') return ['cname.vercel-dns.com'];
      return host === 'acme.com' ? [['compai-domain-verification=org_b']] : [];
    }) as never);
    delete process.env.TRUST_PORTAL_PROJECT_ID;
    delete process.env.VERCEL_TEAM_ID;
    try {
      await expect(
        service.checkDnsRecords('org_b', 'shop.acme.com'),
      ).resolves.toMatchObject({ success: true });
    } finally {
      process.env.TRUST_PORTAL_PROJECT_ID = 'project_1';
      process.env.VERCEL_TEAM_ID = 'team_1';
    }

    expect(mockRows.get('org_b')).toMatchObject({
      domainVerified: true,
      domainClaimed: true,
    });
    expect(mockRows.get('org_a')).toMatchObject({
      domain: null,
      domainClaimed: false,
    });
  });

  it('verification fails when another organization already verified it', async () => {
    row({
      organizationId: 'org_a',
      domain: 'shop.acme.com',
      domainVerified: true,
      domainClaimed: true,
    });
    row({ organizationId: 'org_b', domain: 'shop.acme.com' });
    resolveSpy.mockImplementation((async (host: string, rrtype: string) => {
      if (rrtype === 'CNAME') return ['cname.vercel-dns.com'];
      return host === 'acme.com' ? [['compai-domain-verification=org_b']] : [];
    }) as never);
    delete process.env.TRUST_PORTAL_PROJECT_ID;
    delete process.env.VERCEL_TEAM_ID;
    try {
      await expect(
        service.checkDnsRecords('org_b', 'shop.acme.com'),
      ).resolves.toMatchObject({ success: false });
    } finally {
      process.env.TRUST_PORTAL_PROJECT_ID = 'project_1';
      process.env.VERCEL_TEAM_ID = 'team_1';
    }
    expect(mockRows.get('org_a')?.domainVerified).toBe(true);
    expect(mockRows.get('org_b')?.domainVerified).toBe(false);
  });
});
