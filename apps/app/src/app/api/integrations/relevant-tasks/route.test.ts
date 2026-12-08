import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSession, memberFindFirst, generateObject, limitAiRequest } = vi.hoisted(() => ({
  getSession: vi.fn(),
  memberFindFirst: vi.fn(),
  generateObject: vi.fn(),
  limitAiRequest: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('@/utils/auth', () => ({ auth: { api: { getSession } } }));
vi.mock('@db/server', () => ({
  db: {
    member: { findFirst: memberFindFirst },
    organizationRole: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@ai-sdk/groq', () => ({ groq: () => 'model' }));
vi.mock('ai', () => ({
  generateObject,
  NoObjectGeneratedError: { isInstance: () => false },
}));
vi.mock('@/lib/ai-rate-limit', () => ({ limitAiRequest }));

import { POST } from './route';

const validBody = {
  integrationName: 'Okta',
  integrationDescription: 'Identity provider',
  taskTemplates: [{ id: 'frk_tt_1', name: 'Access review', description: 'Review access' }],
  examplePrompts: ['Check MFA in Okta'],
};

function request(body: unknown) {
  return new Request('http://test/api/integrations/relevant-tasks', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}

describe('POST /api/integrations/relevant-tasks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { id: 'usr_1', role: 'user' },
      session: { activeOrganizationId: 'org_1' },
    });
    memberFindFirst.mockResolvedValue({ role: 'admin', organization: { hasAccess: true } });
    limitAiRequest.mockResolvedValue({ success: true });
    generateObject.mockResolvedValue({
      object: {
        relevantTasks: [
          { taskTemplateId: 'frk_tt_1', taskName: 'Access review', reason: 'r', prompt: 'p' },
        ],
      },
    });
  });

  it('returns relevant tasks for a member who can read integrations', async () => {
    const res = await POST(request(validBody));
    expect(res.status).toBe(200);
    expect((await res.json()).tasks).toHaveLength(1);
    expect(limitAiRequest).toHaveBeenCalledWith({ route: 'relevant-tasks', userId: 'usr_1' });
  });

  it('refuses a request with no session', async () => {
    getSession.mockResolvedValue(null);
    const res = await POST(request(validBody));
    expect(res.status).toBe(401);
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('refuses a signed-in user with no organization', async () => {
    getSession.mockResolvedValue({ user: { id: 'usr_1' }, session: {} });
    const res = await POST(request(validBody));
    expect(res.status).toBe(403);
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('refuses a non-member', async () => {
    memberFindFirst.mockResolvedValue(null);
    const res = await POST(request(validBody));
    expect(res.status).toBe(403);
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('refuses a member without integration:read', async () => {
    memberFindFirst.mockResolvedValue({ role: 'employee', organization: { hasAccess: true } });
    const res = await POST(request(validBody));
    expect(res.status).toBe(403);
    expect(generateObject).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...validBody, integrationName: 'x'.repeat(201) }],
    [{ ...validBody, integrationDescription: 'x'.repeat(5_001) }],
    [{ ...validBody, examplePrompts: Array.from({ length: 51 }, () => 'p') }],
    [{ ...validBody, examplePrompts: ['x'.repeat(2_001)] }],
    [
      {
        ...validBody,
        taskTemplates: Array.from({ length: 1_001 }, (_, i) => ({
          id: `t${i}`,
          name: 'n',
          description: 'd',
        })),
      },
    ],
  ])('rejects an oversized body', async (body) => {
    const res = await POST(request(body));
    expect(res.status).toBe(400);
    expect(generateObject).not.toHaveBeenCalled();
  });

  it('accepts a long stored task description and sends only its start', async () => {
    const longDescription = `${'a'.repeat(150)}${'z'.repeat(30_000)}`;
    const body = {
      ...validBody,
      taskTemplates: [{ id: 'frk_tt_1', name: 'Access review', description: longDescription }],
    };
    const res = await POST(request(body));
    expect(res.status).toBe(200);
    const prompt: string = generateObject.mock.calls[0]?.[0]?.prompt ?? '';
    expect(prompt).toContain('a'.repeat(100));
    expect(prompt).not.toContain('z'.repeat(200));
  });

  it('throttles when the limiter refuses', async () => {
    limitAiRequest.mockResolvedValue({ success: false });
    const res = await POST(request(validBody));
    expect(res.status).toBe(429);
    expect(generateObject).not.toHaveBeenCalled();
  });
});
