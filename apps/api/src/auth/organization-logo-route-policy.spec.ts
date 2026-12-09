jest.mock('better-auth/api', () => ({
  APIError: class APIError extends Error {},
}));

import { APIError } from 'better-auth/api';
import { enforceOrganizationLogoPolicy } from './organization-logo-route-policy';

const noActiveOrg = async () => null;

describe('enforceOrganizationLogoPolicy', () => {
  it('rejects an update whose logo is under another organization prefix', async () => {
    const body = {
      organizationId: 'org_a',
      data: { logo: 'org_b/trust-documents/1-secret.pdf' },
    };
    await expect(
      enforceOrganizationLogoPolicy({
        path: '/organization/update',
        body,
        getActiveOrganizationId: async () => 'org_b',
      }),
    ).rejects.toThrow(APIError);
  });

  it('uses the active organization when organizationId is absent', async () => {
    const getActiveOrganizationId = async () => 'org_a';
    await expect(
      enforceOrganizationLogoPolicy({
        path: '/organization/update',
        body: { data: { logo: 'org_a/logo/1-x.png' } },
        getActiveOrganizationId,
      }),
    ).resolves.toBeUndefined();
    await expect(
      enforceOrganizationLogoPolicy({
        path: '/organization/update',
        body: { data: { logo: 'org_b/logo/1-x.png' } },
        getActiveOrganizationId,
      }),
    ).rejects.toThrow(APIError);
  });

  it('rejects a logo when neither organizationId nor an active org is known', async () => {
    await expect(
      enforceOrganizationLogoPolicy({
        path: '/organization/update',
        body: { data: { logo: 'org_a/logo/1-x.png' } },
        getActiveOrganizationId: noActiveOrg,
      }),
    ).rejects.toThrow(APIError);
  });

  it('allows an own-prefix logo, a clear, and updates without logo', async () => {
    for (const data of [
      { logo: 'org_a/logo/1-x.png' },
      { logo: null },
      { logo: '' },
      { name: 'Acme' },
    ]) {
      await expect(
        enforceOrganizationLogoPolicy({
          path: '/organization/update',
          body: { organizationId: 'org_a', data },
          getActiveOrganizationId: noActiveOrg,
        }),
      ).resolves.toBeUndefined();
    }
  });

  it('drops a caller-supplied logo on create and keeps other fields', async () => {
    const body: Record<string, unknown> = {
      name: 'Acme',
      slug: 'acme',
      logo: 'org_b/logo/1-x.png',
    };
    await enforceOrganizationLogoPolicy({
      path: '/organization/create',
      body,
      getActiveOrganizationId: noActiveOrg,
    });
    expect(body).toEqual({ name: 'Acme', slug: 'acme' });
  });

  it('ignores other routes', async () => {
    const body = { data: { logo: 'org_b/x' } };
    await enforceOrganizationLogoPolicy({
      path: '/organization/list',
      body,
      getActiveOrganizationId: noActiveOrg,
    });
    expect(body.data.logo).toBe('org_b/x');
  });
});
