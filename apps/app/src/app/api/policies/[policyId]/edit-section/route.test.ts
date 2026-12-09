import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSession, memberFindFirst, policyFindFirst, generateText, limitAiRequest } = vi.hoisted(
  () => ({
    getSession: vi.fn(),
    memberFindFirst: vi.fn(),
    policyFindFirst: vi.fn(),
    generateText: vi.fn(),
    limitAiRequest: vi.fn(),
  }),
);

vi.mock('server-only', () => ({}));
vi.mock('@/utils/auth', () => ({ auth: { api: { getSession } } }));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: memberFindFirst },
    policy: { findFirst: policyFindFirst },
    organizationRole: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@ai-sdk/anthropic', () => ({ anthropic: () => 'model' }));
vi.mock('ai', () => ({ generateText }));
vi.mock('@/lib/ai-rate-limit', () => ({ limitAiRequest }));

import { POST } from './route';

const params = { params: Promise.resolve({ policyId: 'pol_1' }) };

function request(body: unknown) {
  return new Request('http://test/api/policies/pol_1/edit-section', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

const validBody = { sectionText: 'Old text', feedback: 'Make it shorter' };

describe('POST /api/policies/[policyId]/edit-section', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { id: 'usr_1', role: 'user' },
      session: { activeOrganizationId: 'org_1' },
    });
    memberFindFirst.mockResolvedValue({ role: 'admin', organization: { hasAccess: true } });
    policyFindFirst.mockResolvedValue({ id: 'pol_1' });
    limitAiRequest.mockResolvedValue({ success: true });
    generateText.mockResolvedValue({ text: 'New text' });
  });

  it('edits the section for a member who can update policies', async () => {
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updatedText: 'New text' });
    expect(policyFindFirst).toHaveBeenCalledWith({
      where: { id: 'pol_1', organizationId: 'org_1' },
      select: { id: true },
    });
    expect(limitAiRequest).toHaveBeenCalledWith({ route: 'edit-section', userId: 'usr_1' });
  });

  it('refuses a request with no session', async () => {
    getSession.mockResolvedValue(null);
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(401);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses a signed-in user with no organization', async () => {
    getSession.mockResolvedValue({ user: { id: 'usr_1' }, session: {} });
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses a non-member', async () => {
    memberFindFirst.mockResolvedValue(null);
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses a member without policy:update', async () => {
    memberFindFirst.mockResolvedValue({ role: 'auditor', organization: { hasAccess: true } });
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses an organization that is not activated', async () => {
    memberFindFirst.mockResolvedValue({ role: 'admin', organization: { hasAccess: false } });
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(403);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses a policy of another organization', async () => {
    policyFindFirst.mockResolvedValue(null);
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(404);
    expect(generateText).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...validBody, sectionText: 'x'.repeat(100_001) }],
    [{ ...validBody, feedback: 'x'.repeat(4_001) }],
    [{ sectionText: 'Old text' }],
  ])('rejects an invalid or oversized body', async (body) => {
    const res = await POST(request(body), params);
    expect(res.status).toBe(400);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('throttles when the limiter refuses', async () => {
    limitAiRequest.mockResolvedValue({ success: false });
    const res = await POST(request(validBody), params);
    expect(res.status).toBe(429);
    expect(generateText).not.toHaveBeenCalled();
  });
});
