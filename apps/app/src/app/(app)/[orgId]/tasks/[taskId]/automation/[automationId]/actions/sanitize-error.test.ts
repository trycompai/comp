import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSession, memberFindFirst, generateText, limitAiRequest } = vi.hoisted(() => ({
  getSession: vi.fn(),
  memberFindFirst: vi.fn(),
  generateText: vi.fn(),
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
vi.mock('ai', () => ({ generateText }));
vi.mock('@/lib/ai-rate-limit', () => ({ limitAiRequest }));

import { sanitizeErrorMessage } from './sanitize-error';

describe('sanitizeErrorMessage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getSession.mockResolvedValue({
      user: { id: 'usr_1', role: 'user' },
      session: { activeOrganizationId: 'org_1' },
    });
    memberFindFirst.mockResolvedValue({ role: 'admin', organization: { hasAccess: true } });
    limitAiRequest.mockResolvedValue({ success: true });
    generateText.mockResolvedValue({ text: 'Friendly message' });
  });

  it('calls the model with a truncated error for a member with task access', async () => {
    await expect(sanitizeErrorMessage('x'.repeat(10_000))).resolves.toBe('Friendly message');
    expect(generateText.mock.calls[0][0].prompt).toHaveLength(4_000);
    expect(limitAiRequest).toHaveBeenCalledWith({ route: 'sanitize-error', userId: 'usr_1' });
  });

  it('refuses a caller with no session and does not call the model', async () => {
    getSession.mockResolvedValue(null);
    await expect(sanitizeErrorMessage('boom')).rejects.toThrow('Unauthorized');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses a non-member and does not call the model', async () => {
    memberFindFirst.mockResolvedValue(null);
    await expect(sanitizeErrorMessage('boom')).rejects.toThrow('Unauthorized');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('refuses a member without task access', async () => {
    memberFindFirst.mockResolvedValue({ role: 'employee', organization: { hasAccess: true } });
    await expect(sanitizeErrorMessage('boom')).rejects.toThrow('Unauthorized');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('redacts locally without the model when the limiter refuses', async () => {
    limitAiRequest.mockResolvedValue({ success: false });
    await expect(sanitizeErrorMessage('Bearer abc.def')).resolves.toBe('Bearer [REDACTED]');
    expect(generateText).not.toHaveBeenCalled();
  });
});
