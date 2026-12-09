import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  memberFindFirst: vi.fn(),
  organizationFindUnique: vi.fn(),
  hasPortalAccess: vi.fn(),
}));

vi.mock('@/app/lib/auth', () => ({
  auth: { api: { getSession: mocks.getSession } },
}));
vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_API_URL: 'http://api.test' } }));
vi.mock('@/utils/portal-access', () => ({ hasPortalAccess: mocks.hasPortalAccess }));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: mocks.memberFindFirst },
    organization: { findUnique: mocks.organizationFindUnique },
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('next/link', () => ({
  default: ({ children }: { children: ReactNode }) => createElement('a', null, children),
}));
vi.mock('@trycompai/design-system', () => ({
  Breadcrumb: () => null,
  PageLayout: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
}));
vi.mock('../forms', async () => {
  const { z } = await import('zod');
  const form = { title: 'Access request', description: '', portalAccessible: true, fields: [] };
  return {
    evidenceFormTypeSchema: z.enum(['access-request', 'whistleblower-report']),
    evidenceFormDefinitions: { 'access-request': form, 'whistleblower-report': form },
  };
});
vi.mock('./PortalFormClient', () => ({
  PortalFormClient: ({ formTitle }: { formTitle: string }) =>
    createElement('h1', null, `FORM:${formTitle}`),
}));
vi.mock('./submissions/PortalSubmissionsClient', () => ({
  PortalSubmissionsClient: ({ formTitle }: { formTitle: string }) =>
    createElement('h1', null, `SUBMISSIONS:${formTitle}`),
}));

import PortalCompanyFormPage from './page';
import PortalSubmissionsPage from './submissions/page';

type OrgState = 'enabled' | 'disabled' | 'missing';

function setOrg(state: OrgState) {
  mocks.organizationFindUnique.mockResolvedValue(
    state === 'missing'
      ? null
      : {
          whistleblowerReportEnabled: state === 'enabled',
          accessRequestFormEnabled: state === 'enabled',
        },
  );
}

const pages = [
  { name: 'form page', render: PortalCompanyFormPage, marker: 'FORM:' },
  { name: 'submissions page', render: PortalSubmissionsPage, marker: 'SUBMISSIONS:' },
];

describe.each(pages)('portal evidence $name authorization', ({ render, marker }) => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => [] }));
    mocks.getSession.mockResolvedValue({ user: { id: 'usr_member' } });
    mocks.memberFindFirst.mockImplementation(
      ({ where }: { where: { userId: string; organizationId: string } }) =>
        Promise.resolve(
          where.organizationId === 'org_member' && where.userId === 'usr_member'
            ? { id: 'mem_1', role: 'employee' }
            : null,
        ),
    );
    mocks.hasPortalAccess.mockResolvedValue(true);
  });

  async function renderPage({
    orgId,
    formType = 'access-request',
  }: {
    orgId: string;
    formType?: string;
  }) {
    const page = await render({
      params: Promise.resolve({ orgId, formType }),
      searchParams: Promise.resolve({}),
    });
    return renderToStaticMarkup(page);
  }

  it.each<OrgState>(['enabled', 'disabled', 'missing'])(
    'redirects a non-member the same way when the org is %s, before any org lookup',
    async (state) => {
      setOrg(state);

      await expect(renderPage({ orgId: 'org_other' })).rejects.toThrow(/^REDIRECT:\/$/);
      expect(mocks.organizationFindUnique).not.toHaveBeenCalled();
    },
  );

  it('redirects a member without portal access before any org lookup', async () => {
    setOrg('disabled');
    mocks.hasPortalAccess.mockResolvedValue(false);

    await expect(renderPage({ orgId: 'org_member' })).rejects.toThrow('REDIRECT:/');
    expect(mocks.organizationFindUnique).not.toHaveBeenCalled();
  });

  it('sends an unauthenticated request to sign in without any lookup', async () => {
    mocks.getSession.mockResolvedValue(null);
    setOrg('enabled');

    await expect(renderPage({ orgId: 'org_member' })).rejects.toThrow('REDIRECT:/auth');
    expect(mocks.memberFindFirst).not.toHaveBeenCalled();
    expect(mocks.organizationFindUnique).not.toHaveBeenCalled();
  });

  it('renders the page for a member when the form is enabled', async () => {
    setOrg('enabled');

    const html = await renderPage({ orgId: 'org_member' });
    expect(html).toContain(marker);
  });

  it('keeps notFound for a member when the form is disabled', async () => {
    setOrg('disabled');

    await expect(renderPage({ orgId: 'org_member' })).rejects.toThrow('NOT_FOUND');
  });
});
