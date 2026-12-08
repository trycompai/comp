import { CommentEntityType } from '@db';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Logger,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { ActingUserResolver } from '../auth/acting-user.service';
import { AuthContext, OrganizationId } from '../auth/auth-context.decorator';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import type {
  AuthContext as AuthContextType,
  AuthenticatedRequest,
} from '../auth/types';
import { CommentsPermissionGuard } from './comments-permission.guard';
import { credentialAuthorId } from './comment-moderation';
import { CommentsService } from './comments.service';
import { CommentResponseDto } from './dto/comment-responses.dto';
import { CreateCommentDto } from './dto/create-comment.dto';
import { DeleteCommentDto } from './dto/delete-comment.dto';
import { UpdateCommentDto } from './dto/update-comment.dto';

@ApiTags('Comments')
@Controller({ path: 'comments', version: '1' })
// CommentsPermissionGuard replaces the standard PermissionGuard so that
// permission checks scale by entityType (task/finding/policy/vendor/risk)
// rather than always gating on `task:*`. See comments-permission.guard.ts.
@UseGuards(HybridAuthGuard, CommentsPermissionGuard)
@ApiSecurity('apikey')
export class CommentsController {
  private readonly logger = new Logger(CommentsController.name);

  constructor(
    private readonly commentsService: CommentsService,
    private readonly actingUser: ActingUserResolver,
  ) {}

  private warnIgnoredUserId({
    route,
    userId,
    authContext,
  }: {
    route: string;
    userId: string | undefined;
    authContext: AuthContextType;
  }): void {
    if (!userId) return;
    this.logger.warn(
      `Ignoring deprecated userId in ${route} body (authType: ${authContext.authType}). The acting user is resolved from the credential.`,
    );
  }

  private async authorIdOf(params: {
    req: AuthenticatedRequest;
    organizationId: string;
    authContext: AuthContextType;
  }): Promise<string | undefined> {
    if (params.authContext.authType !== 'api-key') {
      return credentialAuthorId({ authContext: params.authContext });
    }
    const acting = await this.actingUser.resolve(params.req, params.organizationId);
    return credentialAuthorId({ authContext: params.authContext, acting });
  }

  @Get()
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get comments for an entity',
    description:
      'Retrieve all comments for a specific entity (task, policy, vendor, etc.)',
  })
  @ApiQuery({
    name: 'entityId',
    description: 'ID of the entity to get comments for',
    example: 'tsk_abc123def456',
  })
  @ApiQuery({
    name: 'entityType',
    description: 'Type of entity',
    enum: CommentEntityType,
    example: 'task',
  })
  @ApiResponse({
    status: 200,
    description: 'Comments retrieved successfully',
    type: [CommentResponseDto],
  })
  async getComments(
    @OrganizationId() organizationId: string,
    @Query('entityId') entityId: string,
    @Query('entityType') entityType: CommentEntityType,
  ): Promise<CommentResponseDto[]> {
    return await this.commentsService.getComments(
      organizationId,
      entityId,
      entityType,
    );
  }

  @Post()
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Create a new comment',
    description:
      'Create a comment with optional attachments. The author comes from the credential: the signed-in user, or an API key creator (else the org owner). Body userId is ignored.',
  })
  @ApiResponse({
    status: 201,
    description: 'Comment created successfully',
    type: CommentResponseDto,
  })
  async createComment(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Req() req: AuthenticatedRequest,
    @Body() createCommentDto: CreateCommentDto,
  ): Promise<CommentResponseDto> {
    this.warnIgnoredUserId({
      route: 'POST /v1/comments',
      userId: createCommentDto.userId,
      authContext,
    });

    const acting = await this.actingUser.resolve(req, organizationId);
    if (!acting.userId) {
      throw new BadRequestException(
        'Cannot attribute this comment: your organization must have at least one active user with the "owner" role.',
      );
    }

    return await this.commentsService.createComment(
      organizationId,
      acting.userId,
      createCommentDto,
    );
  }

  @Put(':commentId')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Update a comment',
    description:
      'Edit your own comment. Only the author can edit: the signed-in user, or the API key creator for comments posted with that key. Body userId is ignored.',
  })
  @ApiParam({
    name: 'commentId',
    description: 'Unique comment identifier',
    example: 'cmt_abc123def456',
  })
  @ApiResponse({
    status: 200,
    description: 'Comment updated successfully',
    type: CommentResponseDto,
  })
  async updateComment(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Req() req: AuthenticatedRequest,
    @Param('commentId') commentId: string,
    @Body() updateCommentDto: UpdateCommentDto,
  ): Promise<CommentResponseDto> {
    this.warnIgnoredUserId({
      route: 'PUT /v1/comments',
      userId: updateCommentDto.userId,
      authContext,
    });

    return await this.commentsService.updateComment(
      organizationId,
      commentId,
      await this.authorIdOf({ req, organizationId, authContext }),
      updateCommentDto.content,
      updateCommentDto.contextUrl,
    );
  }

  @Delete(':commentId')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Delete a comment',
    description:
      'Delete a comment and its attachments. The author (signed-in user or API key creator) can delete it; deleting another member\'s comment needs an API key with organization:update.',
  })
  @ApiParam({
    name: 'commentId',
    description: 'Unique comment identifier',
    example: 'cmt_abc123def456',
  })
  @ApiBody({
    description: 'Delete comment request body',
    schema: {
      type: 'object',
      properties: {
        userId: {
          type: 'string',
          description:
            'Deprecated and ignored: the acting user is resolved from the credential.',
          example: 'usr_abc123def456',
          deprecated: true,
        },
      },
    },
  })
  @ApiResponse({
    status: 200,
    description: 'Comment deleted successfully',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean', example: true },
            deletedCommentId: { type: 'string', example: 'cmt_abc123def456' },
            message: {
              type: 'string',
              example: 'Comment deleted successfully',
            },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: 'Unauthorized - Invalid authentication',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: { message: { type: 'string', example: 'Unauthorized' } },
        },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Comment not found',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            message: {
              type: 'string',
              example: 'Comment with ID cmt_abc123def456 not found',
            },
          },
        },
      },
    },
  })
  async deleteComment(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Req() req: AuthenticatedRequest,
    @Param('commentId') commentId: string,
    @Body() deleteDto: DeleteCommentDto,
  ): Promise<{ success: boolean; deletedCommentId: string; message: string }> {
    this.warnIgnoredUserId({
      route: 'DELETE /v1/comments',
      userId: deleteDto.userId,
      authContext,
    });

    await this.commentsService.deleteComment(
      organizationId,
      commentId,
      await this.authorIdOf({ req, organizationId, authContext }),
      authContext,
    );

    return {
      success: true,
      deletedCommentId: commentId,
      message: 'Comment deleted successfully',
    };
  }
}
