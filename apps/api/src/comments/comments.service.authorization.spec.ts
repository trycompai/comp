const mockDb = {
  comment: { findFirst: jest.fn(), update: jest.fn(), delete: jest.fn() },
  attachment: { findMany: jest.fn() },
  organizationRole: { findMany: jest.fn() },
  $transaction: jest.fn(),
};

jest.mock('@db', () => ({
  db: mockDb,
  AttachmentEntityType: { comment: 'comment' },
  CommentEntityType: { task: 'task', finding: 'finding' },
}));

jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {
    owner: { organization: ['update'], task: ['update'] },
    admin: { organization: ['update'], task: ['update'] },
    employee: { task: ['read'] },
  },
}));

import { BadRequestException } from '@nestjs/common';
import type { ResolvedActingUser } from '../auth/acting-user.service';
import type { AuthContext } from '../auth/types';
import { credentialAuthorId } from './comment-moderation';
import { CommentsService } from './comments.service';

const ORG = 'org_1';
const COMMENT_ID = 'cmt_1';
const AUTHOR = 'usr_author';
const OTHER = 'usr_other';

function session(userId: string, roles: string[]): AuthContext {
  return {
    organizationId: ORG,
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userId,
    userRoles: roles,
  };
}

function apiKey(scopes: string[], userId?: string): AuthContext {
  return {
    organizationId: ORG,
    authType: 'api-key',
    isApiKey: true,
    isPlatformAdmin: false,
    userId,
    userRoles: null,
    apiKeyScopes: scopes,
  };
}

const serviceToken: AuthContext = {
  organizationId: ORG,
  authType: 'service',
  isApiKey: false,
  isServiceToken: true,
  serviceName: 'svc',
  isPlatformAdmin: false,
  userId: AUTHOR,
  userRoles: null,
};

describe('CommentsService comment authorization', () => {
  let service: CommentsService;
  const notifyMentionedUsers = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.comment.findFirst.mockResolvedValue({
      id: COMMENT_ID,
      content: 'original',
      entityType: 'task',
      entityId: 'tsk_1',
      author: {
        userId: AUTHOR,
        deactivated: false,
        user: { id: AUTHOR, name: 'A', email: 'a@x.io', image: null },
      },
    });
    mockDb.comment.update.mockResolvedValue({
      id: COMMENT_ID,
      content: 'edited',
      createdAt: new Date(),
    });
    mockDb.attachment.findMany.mockResolvedValue([]);
    mockDb.organizationRole.findMany.mockResolvedValue([]);
    mockDb.$transaction.mockImplementation(
      (fn: (tx: typeof mockDb) => Promise<unknown>) => fn(mockDb),
    );
    service = new CommentsService(
      {
        getAttachments: jest.fn().mockResolvedValue([]),
        deleteAttachment: jest.fn(),
      } as never,
      { notifyMentionedUsers } as never,
    );
  });

  describe('credentialAuthorId', () => {
    const creator: ResolvedActingUser = { userId: AUTHOR, source: 'api-key-creator' };
    const ownerFallback: ResolvedActingUser = { userId: AUTHOR, source: 'org-owner-fallback' };

    it('uses the session user', () => {
      expect(credentialAuthorId({ authContext: session(AUTHOR, ['employee']) })).toBe(AUTHOR);
    });

    it('uses the recorded creator of an API key', () => {
      expect(
        credentialAuthorId({ authContext: apiKey(['task:update']), acting: creator }),
      ).toBe(AUTHOR);
    });

    it('uses the owner fallback of an API key without a recorded creator, as its comments are attributed to it', () => {
      expect(
        credentialAuthorId({ authContext: apiKey(['task:update']), acting: ownerFallback }),
      ).toBe(AUTHOR);
    });

    it.each<[string, AuthContext, ResolvedActingUser | undefined]>([
      ['an API key carrying a user id but no resolved acting user', apiKey(['task:update'], AUTHOR), undefined],
      ['a service token naming the author', serviceToken, creator],
    ])('gives no author identity to %s', (_, authContext, acting) => {
      expect(credentialAuthorId({ authContext, acting })).toBeUndefined();
    });
  });

  describe('updateComment', () => {
    it('lets the author edit', async () => {
      await service.updateComment(ORG, COMMENT_ID, AUTHOR, 'edited');
      expect(mockDb.comment.update).toHaveBeenCalled();
    });

    it.each<[string, string | undefined]>([
      ['another member, even an admin', OTHER],
      ['a credential without an author identity', undefined],
    ])('rejects %s and leaves the comment unchanged', async (_, authorId) => {
      await expect(
        service.updateComment(ORG, COMMENT_ID, authorId, 'rewritten'),
      ).rejects.toThrow(new BadRequestException('You can only edit your own comments'));
      expect(mockDb.comment.update).not.toHaveBeenCalled();
      expect(notifyMentionedUsers).not.toHaveBeenCalled();
    });
  });

  describe('deleteComment', () => {
    it.each<[string, string | undefined, AuthContext]>([
      ['the session author', AUTHOR, session(AUTHOR, ['employee'])],
      ['the API key creator who wrote it', AUTHOR, apiKey(['task:update'])],
      ['an API key with organization:update', undefined, apiKey(['task:update', 'organization:update'])],
    ])('allows %s', async (_, authorId, ctx) => {
      await service.deleteComment(ORG, COMMENT_ID, authorId, ctx);
      expect(mockDb.comment.delete).toHaveBeenCalled();
    });

    it.each<[string, string | undefined, AuthContext]>([
      ['a non-moderator member', OTHER, session(OTHER, ['employee'])],
      ['an admin session (sessions stay author-only)', OTHER, session(OTHER, ['admin'])],
      ['a task:update API key of another member', OTHER, apiKey(['task:update'])],
      ['a task:update API key carrying the author id', undefined, apiKey(['task:update'], AUTHOR)],
      ['a service token naming the author', undefined, serviceToken],
    ])('rejects %s', async (_, authorId, ctx) => {
      await expect(
        service.deleteComment(ORG, COMMENT_ID, authorId, ctx),
      ).rejects.toThrow(new BadRequestException('You can only delete your own comments'));
      expect(mockDb.comment.delete).not.toHaveBeenCalled();
    });
  });
});
