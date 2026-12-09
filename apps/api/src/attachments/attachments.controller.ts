import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { AuthContext } from '../auth/auth-context.decorator';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequireAnyPermission } from '../auth/require-any-permission.decorator';
import type { AuthContext as AuthContextType } from '../auth/types';
import { AttachmentResponseDto } from '../tasks/dto/task-responses.dto';
import {
  assertCanReadAttachment,
  assertCanUploadAttachment,
} from './attachment-access';
import { AttachmentsService } from './attachments.service';
import { CreateAttachmentDto } from './create-attachment.dto';

@ApiTags('Attachments')
@Controller({ path: 'attachments', version: '1' })
@UseGuards(HybridAuthGuard, PermissionGuard)
@ApiSecurity('apikey')
export class AttachmentsController {
  constructor(private readonly attachmentsService: AttachmentsService) {}

  @Post()
  @RequireAnyPermission(
    { resource: 'evidence', actions: ['create'] },
    { resource: 'vendor', actions: ['update'] },
    { resource: 'risk', actions: ['update'] },
  )
  @ApiOperation({
    summary: 'Upload an attachment to a task, vendor or risk',
    description:
      'Upload a base64-encoded file and attach it to an existing task (needs evidence:create), vendor (vendor:update) or risk (risk:update) in your organization. The file goes to S3 and a record is created.',
  })
  @ApiBody({ type: CreateAttachmentDto })
  @ApiResponse({
    status: 201,
    description: 'Attachment uploaded successfully',
    type: AttachmentResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Invalid file data, unsupported file type, or file too large',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            message: {
              type: 'string',
              example: 'File size exceeds maximum allowed size of 100MB',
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
  async createAttachment(
    @AuthContext() authContext: AuthContextType,
    @Body() body: CreateAttachmentDto,
  ): Promise<AttachmentResponseDto> {
    await assertCanUploadAttachment({
      authContext,
      entityType: body.entityType,
      entityId: body.entityId,
    });

    // For API key auth, userId must be provided in the request body.
    // For session auth, use the authenticated user's ID.
    let userId: string;
    if (authContext.isApiKey) {
      if (!body.userId) {
        throw new BadRequestException(
          'User ID is required when using API key authentication. Provide userId in the request body.',
        );
      }
      userId = body.userId;
    } else {
      if (!authContext.userId) {
        throw new BadRequestException('User ID is required');
      }
      userId = authContext.userId;
    }

    return this.attachmentsService.uploadAttachment(
      authContext.organizationId,
      body.entityId,
      body.entityType,
      {
        fileName: body.fileName,
        fileType: body.fileType,
        fileData: body.fileData,
        description: body.description,
      },
      userId,
    );
  }

  @Get(':attachmentId/download')
  @RequireAnyPermission(
    { resource: 'evidence', actions: ['read'] },
    { resource: 'vendor', actions: ['read'] },
    { resource: 'risk', actions: ['read'] },
    { resource: 'member', actions: ['read'] },
    { resource: 'task', actions: ['read'] },
    { resource: 'trust', actions: ['read'] },
    { resource: 'policy', actions: ['read'] },
    { resource: 'finding', actions: ['read'] },
  )
  @ApiOperation({
    summary: 'Get attachment download URL',
    description:
      'Generate a fresh signed URL for downloading an attachment. Needs read access to the record that owns it, e.g. evidence:read for task evidence or member:read for HR documents.',
  })
  @ApiParam({
    name: 'attachmentId',
    description: 'Unique attachment identifier',
    example: 'att_abc123def456',
  })
  @ApiResponse({
    status: 200,
    description: 'Download URL generated successfully',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          properties: {
            downloadUrl: {
              type: 'string',
              description: 'Signed URL for downloading the file',
              example:
                'https://bucket.s3.amazonaws.com/path/to/file.pdf?signature=...',
            },
            expiresIn: {
              type: 'number',
              description: 'URL expiration time in seconds',
              example: 900,
            },
          },
        },
      },
    },
  })
  async getAttachmentDownloadUrl(
    @AuthContext() authContext: AuthContextType,
    @Param('attachmentId') attachmentId: string,
  ): Promise<{ downloadUrl: string; expiresIn: number }> {
    await assertCanReadAttachment({ authContext, attachmentId });
    return await this.attachmentsService.getAttachmentDownloadUrl(
      authContext.organizationId,
      attachmentId,
    );
  }
}
