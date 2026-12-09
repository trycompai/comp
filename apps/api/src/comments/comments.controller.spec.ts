import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { ActingUserResolver } from '../auth/acting-user.service';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import type { AuthContext, AuthenticatedRequest } from '../auth/types';
import { CommentsController } from './comments.controller';
import { CommentsService } from './comments.service';

// Mock auth.server to avoid importing better-auth ESM in Jest
jest.mock('@db', () => ({
  ...jest.requireActual('@prisma/client'),
  db: {},
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      constructor(message: string, { code }: { code: string }) {
        super(message);
        this.code = code;
      }
    },
  },
}));

jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

describe('CommentsController', () => {
  let controller: CommentsController;
  let commentsService: jest.Mocked<CommentsService>;

  const mockCommentsService = {
    getComments: jest.fn(),
    createComment: jest.fn(),
    updateComment: jest.fn(),
    deleteComment: jest.fn(),
  };

  const mockActingUser = { resolve: jest.fn() };
  const req = {} as AuthenticatedRequest;

  const mockGuard = { canActivate: jest.fn().mockReturnValue(true) };

  const mockAuthContext: AuthContext = {
    organizationId: 'org_123',
    authType: 'session',
    isApiKey: false,
    isPlatformAdmin: false,
    userId: 'usr_123',
    userEmail: 'test@example.com',
    userRoles: ['admin'],
  };

  const apiKeyAuthContext: AuthContext = {
    organizationId: 'org_123',
    authType: 'api-key',
    isApiKey: true,
    isPlatformAdmin: false,
    userId: undefined,
    userEmail: undefined,
    userRoles: ['admin'],
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [CommentsController],
      providers: [
        { provide: CommentsService, useValue: mockCommentsService },
        { provide: ActingUserResolver, useValue: mockActingUser },
      ],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue(mockGuard)
      .overrideGuard(PermissionGuard)
      .useValue(mockGuard)
      .compile();

    controller = module.get<CommentsController>(CommentsController);
    commentsService = module.get(CommentsService);

    jest.clearAllMocks();
  });

  describe('getComments', () => {
    it('should call commentsService.getComments with correct parameters', async () => {
      const comments = [{ id: 'cmt_1', content: 'Hello' }];
      mockCommentsService.getComments.mockResolvedValue(comments);

      const result = await controller.getComments(
        'org_123',
        'tsk_1',
        'task' as never,
      );

      expect(commentsService.getComments).toHaveBeenCalledWith(
        'org_123',
        'tsk_1',
        'task',
      );
      expect(result).toEqual(comments);
    });
  });

  describe('createComment', () => {
    const dto = {
      content: 'New comment',
      entityId: 'tsk_1',
      entityType: 'task' as never,
    };

    it('creates the comment as the user resolved from the credential', async () => {
      mockActingUser.resolve.mockResolvedValue({
        userId: 'usr_123',
        source: 'session',
      });
      const created = { id: 'cmt_1', ...dto };
      mockCommentsService.createComment.mockResolvedValue(created);

      const result = await controller.createComment(
        'org_123',
        mockAuthContext,
        req,
        dto,
      );

      expect(mockActingUser.resolve).toHaveBeenCalledWith(req, 'org_123');
      expect(commentsService.createComment).toHaveBeenCalledWith(
        'org_123',
        'usr_123',
        dto,
      );
      expect(result).toEqual(created);
    });

    it('does not let an API key post as the member named in the body', async () => {
      mockActingUser.resolve.mockResolvedValue({
        userId: 'usr_key_creator',
        source: 'api-key-creator',
      });
      mockCommentsService.createComment.mockResolvedValue({ id: 'cmt_1' });

      await controller.createComment('org_123', apiKeyAuthContext, req, {
        ...dto,
        userId: 'usr_victim',
      });

      expect(commentsService.createComment).toHaveBeenCalledWith(
        'org_123',
        'usr_key_creator',
        expect.anything(),
      );
    });

    it('rejects the request when no user can be attributed', async () => {
      mockActingUser.resolve.mockResolvedValue({
        userId: null,
        source: 'org-owner-fallback',
      });

      await expect(
        controller.createComment('org_123', apiKeyAuthContext, req, dto),
      ).rejects.toThrow(BadRequestException);
      expect(commentsService.createComment).not.toHaveBeenCalled();
    });
  });

  describe('updateComment', () => {
    it('passes the session user as the author', async () => {
      const dto = { content: 'Updated content', contextUrl: 'https://example.com' };
      mockCommentsService.updateComment.mockResolvedValue({ id: 'cmt_1' });

      await controller.updateComment('org_123', mockAuthContext, req, 'cmt_1', dto);

      expect(mockActingUser.resolve).not.toHaveBeenCalled();
      expect(commentsService.updateComment).toHaveBeenCalledWith(
        'org_123',
        'cmt_1',
        'usr_123',
        'Updated content',
        'https://example.com',
      );
    });

    it('uses the API key creator, never a body userId, as the author', async () => {
      mockActingUser.resolve.mockResolvedValue({
        userId: 'usr_key_creator',
        source: 'api-key-creator',
      });
      mockCommentsService.updateComment.mockResolvedValue({ id: 'cmt_1' });

      await controller.updateComment('org_123', apiKeyAuthContext, req, 'cmt_1', {
        content: 'Updated',
        userId: 'usr_author',
      });

      expect(commentsService.updateComment).toHaveBeenCalledWith(
        'org_123',
        'cmt_1',
        'usr_key_creator',
        'Updated',
        undefined,
      );
    });

    it('uses the owner fallback of a key without a recorded creator, never a body userId', async () => {
      mockActingUser.resolve.mockResolvedValue({
        userId: 'usr_owner',
        source: 'org-owner-fallback',
      });
      mockCommentsService.updateComment.mockResolvedValue({ id: 'cmt_1' });

      await controller.updateComment('org_123', apiKeyAuthContext, req, 'cmt_1', {
        content: 'Updated',
        userId: 'usr_someone_else',
      });

      expect(commentsService.updateComment).toHaveBeenCalledWith(
        'org_123',
        'cmt_1',
        'usr_owner',
        'Updated',
        undefined,
      );
    });
  });

  describe('deleteComment', () => {
    it('passes the session author and auth context, and returns success', async () => {
      mockCommentsService.deleteComment.mockResolvedValue(undefined);

      const result = await controller.deleteComment(
        'org_123',
        mockAuthContext,
        req,
        'cmt_1',
        {},
      );

      expect(commentsService.deleteComment).toHaveBeenCalledWith(
        'org_123',
        'cmt_1',
        'usr_123',
        mockAuthContext,
      );
      expect(result).toEqual({
        success: true,
        deletedCommentId: 'cmt_1',
        message: 'Comment deleted successfully',
      });
    });

    it('does not adopt a body userId as the author for API key auth', async () => {
      mockActingUser.resolve.mockResolvedValue({
        userId: 'usr_key_creator',
        source: 'api-key-creator',
      });
      mockCommentsService.deleteComment.mockResolvedValue(undefined);

      await controller.deleteComment('org_123', apiKeyAuthContext, req, 'cmt_1', {
        userId: 'usr_author',
      });

      expect(commentsService.deleteComment).toHaveBeenCalledWith(
        'org_123',
        'cmt_1',
        'usr_key_creator',
        apiKeyAuthContext,
      );
    });
  });
});
