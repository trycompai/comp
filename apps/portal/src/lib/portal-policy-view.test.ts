import { describe, expect, it } from 'vitest';
import { toPortalMember, toPortalPolicyView } from './portal-policy-view';

const row = {
  id: 'pol_1',
  organizationId: 'org_1',
  name: 'Access policy',
  description: null,
  status: 'published' as const,
  content: [{ text: 'Old policy-level content' }],
  pdfUrl: 'policy.pdf',
  displayFormat: 'EDITOR' as const,
  signedBy: ['mem_other', 'mem_me'],
  updatedAt: new Date('2026-01-01'),
  currentVersion: {
    id: 'pv_1',
    policyId: 'pol_1',
    content: [{ text: 'Published version' }],
    pdfUrl: null,
    version: 2,
  },
};

describe('toPortalPolicyView', () => {
  it('serializes only the published version and a signed flag', () => {
    const view = toPortalPolicyView({ policy: row, memberId: 'mem_me' });
    const json = JSON.stringify(view);

    expect(view.content).toEqual([{ text: 'Published version' }]);
    expect(view.isAccepted).toBe(true);
    expect(view.versionId).toBe('pv_1');
    expect(view.pdfUrl).toBeNull();
    expect(json).not.toContain('Old policy-level content');
    expect(json).not.toContain('mem_other');
    expect(json).not.toContain('signedBy');
  });

  it('falls back to policy content when there is no version', () => {
    const view = toPortalPolicyView({
      policy: { ...row, currentVersion: null },
      memberId: 'mem_new',
    });
    expect(view.content).toEqual([{ text: 'Old policy-level content' }]);
    expect(view.isAccepted).toBe(false);
    expect(view.pdfUrl).toBe('policy.pdf');
  });
});

describe('toPortalMember', () => {
  it('keeps only identifiers', () => {
    const member = {
      id: 'mem_1',
      organizationId: 'org_1',
      hasAccess: true,
      externalUserId: 'ext',
    };
    expect(toPortalMember(member)).toEqual({ id: 'mem_1', organizationId: 'org_1' });
  });
});
