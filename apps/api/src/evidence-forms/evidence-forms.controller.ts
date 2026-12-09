import { ActingUserResolver } from '@/auth/acting-user.service';
import { AuthContext, OrganizationId } from '@/auth/auth-context.decorator';
import { HybridAuthGuard } from '@/auth/hybrid-auth.guard';
import { PermissionGuard } from '@/auth/permission.guard';
import { RequireAnyPermission } from '@/auth/require-any-permission.decorator';
import { RequirePermission } from '@/auth/require-permission.decorator';
import type {
  AuthContext as AuthContextType,
  AuthenticatedRequest,
} from '@/auth/types';
import { AuditBodyKeys, AuditRead } from '@/audit/skip-audit-log.decorator';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiSecurity, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { EvidenceFormsService } from './evidence-forms.service';

@ApiTags('Evidence Forms')
@Controller({ path: 'evidence-forms', version: '1' })
@UseGuards(HybridAuthGuard, PermissionGuard)
@ApiSecurity('apikey')
@ApiHeader({
  name: 'X-Organization-Id',
  description:
    'Organization ID (required for session auth, optional for API key auth)',
  required: false,
})
export class EvidenceFormsController {
  constructor(
    private readonly evidenceFormsService: EvidenceFormsService,
    private readonly actingUser: ActingUserResolver,
  ) {}

  @Get()
  @RequirePermission('evidence', 'read')
  @ApiOperation({
    summary: 'List evidence forms',
    description: 'List all available pre-built evidence forms',
  })
  listForms() {
    return this.evidenceFormsService.listForms();
  }

  @Get('statuses')
  @RequirePermission('evidence', 'read')
  @ApiOperation({
    summary: 'Get submission statuses for all forms',
    description:
      'Returns the latest submission date per form type for the active organization',
  })
  async getFormStatuses(@OrganizationId() organizationId: string) {
    return this.evidenceFormsService.getFormStatuses(organizationId);
  }

  @Get('settings')
  @RequirePermission('evidence', 'read')
  @ApiOperation({
    summary: 'Get document relevance settings',
    description:
      'Returns organization-scoped relevance settings for evidence forms',
  })
  async getFormSettings(@OrganizationId() organizationId: string) {
    return this.evidenceFormsService.getFormSettings(organizationId);
  }

  @Patch(':formType/settings')
  @RequirePermission('evidence', 'update')
  @ApiOperation({
    summary: 'Update document relevance setting',
    description:
      'Marks an evidence form as relevant or not relevant for the active organization',
  })
  async updateFormSetting(
    @OrganizationId() organizationId: string,
    @Param('formType') formType: string,
    @Body() body: unknown,
  ) {
    return this.evidenceFormsService.updateFormSetting({
      organizationId,
      formType,
      payload: body,
    });
  }

  @Get('my-submissions')
  @RequirePermission('portal', 'update')
  @ApiOperation({
    summary: 'Get current user submissions',
    description:
      'Returns all evidence form submissions by the authenticated user for the active organization',
  })
  async getMySubmissions(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Query('formType') formType?: string,
  ) {
    return this.evidenceFormsService.getMySubmissions({
      organizationId,
      authContext,
      formType,
    });
  }

  @Get('my-submissions/pending-count')
  @RequirePermission('portal', 'update')
  @ApiOperation({
    summary: 'Get pending submission count for current user',
    description:
      'Returns the count of pending evidence submissions for the authenticated user',
  })
  async getPendingSubmissionCount(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
  ) {
    return this.evidenceFormsService.getPendingSubmissionCount({
      organizationId,
      authContext,
    });
  }

  @Get(':formType')
  @RequirePermission('evidence', 'read')
  @ApiOperation({
    summary: 'Get form definition and submissions',
    description:
      'Fetch a specific form definition with submissions for the active organization',
  })
  async getFormWithSubmissions(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Param('formType') formType: string,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.evidenceFormsService.getFormWithSubmissions({
      organizationId,
      authContext,
      formType,
      search,
      limit,
      offset,
    });
  }

  @Get(':formType/submissions/:submissionId')
  @RequirePermission('evidence', 'read')
  @ApiOperation({
    summary: 'Get a single submission',
    description:
      'Fetch one evidence form submission for the active organization',
  })
  async getSubmission(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Param('formType') formType: string,
    @Param('submissionId') submissionId: string,
  ) {
    return this.evidenceFormsService.getSubmission({
      organizationId,
      authContext,
      formType,
      submissionId,
    });
  }

  @Delete(':formType/submissions/:submissionId')
  @RequirePermission('evidence', 'delete')
  @ApiOperation({
    summary: 'Delete a submission',
    description:
      'Remove an evidence form submission for the active organization. Requires evidence:delete.',
  })
  async deleteSubmission(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Param('formType') formType: string,
    @Param('submissionId') submissionId: string,
  ) {
    return this.evidenceFormsService.deleteSubmission({
      organizationId,
      authContext,
      formType,
      submissionId,
    });
  }

  @Post(':formType/submissions')
  @RequireAnyPermission(
    { resource: 'portal', actions: ['update'] },
    { resource: 'evidence', actions: ['create'] },
  )
  // Submissions (e.g. whistleblower reports) stay out of the audit trail.
  @AuditBodyKeys()
  @ApiOperation({
    summary: 'Submit evidence form entry',
    description:
      'Create an evidence form submission. Portal forms need portal:update; other forms need evidence:create. API key callers are attributed to the org owner.',
  })
  async submitForm(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Param('formType') formType: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const actingUserId = await this.resolveActingUserId({ req, organizationId });
    return this.evidenceFormsService.submitForm({
      organizationId,
      formType,
      payload: body,
      authContext,
      actingUserId,
    });
  }

  @Post(':formType/upload-submission')
  @RequirePermission('evidence', 'create')
  @ApiOperation({
    summary: 'Upload a file as an evidence submission',
    description:
      'Upload a PDF or image file and create a submission for the given form type, bypassing form-specific validation. ' +
      "Accepts session, API key, or service token auth. For API key / service token callers without an explicit user attribution, the submission is attributed to the org's oldest owner.",
  })
  async uploadSubmission(
    @OrganizationId() organizationId: string,
    @Param('formType') formType: string,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    const acting = await this.actingUser.resolve(req, organizationId);
    if (!acting.userId) {
      throw new BadRequestException(
        'Cannot attribute this submission — your organization must have at least one user with the "owner" role.',
      );
    }
    return this.evidenceFormsService.uploadSubmission({
      organizationId,
      formType,
      userId: acting.userId,
      payload: body,
    });
  }

  @Patch(':formType/submissions/:submissionId/review')
  @RequirePermission('evidence', 'update')
  @ApiOperation({
    summary: 'Review a submission',
    description:
      'Approve or reject an evidence form submission with an optional reason',
  })
  async reviewSubmission(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Param('formType') formType: string,
    @Param('submissionId') submissionId: string,
    @Body() body: unknown,
  ) {
    return this.evidenceFormsService.reviewSubmission({
      organizationId,
      formType,
      submissionId,
      payload: body,
      authContext,
    });
  }

  @Post('uploads')
  @RequireAnyPermission(
    { resource: 'portal', actions: ['update'] },
    { resource: 'evidence', actions: ['create'] },
  )
  @ApiOperation({
    summary: 'Upload evidence form file',
    description:
      'Upload a file for evidence form fields and return file metadata for submission payload. Same permission rule as submitting the form.',
  })
  async uploadFile(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Body() body: unknown,
    @Req() req: AuthenticatedRequest,
  ) {
    await this.resolveActingUserId({ req, organizationId });
    return this.evidenceFormsService.uploadFile({
      organizationId,
      authContext,
      payload: body,
    });
  }

  private async resolveActingUserId({
    req,
    organizationId,
  }: {
    req: AuthenticatedRequest;
    organizationId: string;
  }): Promise<string> {
    const acting = await this.actingUser.resolve(req, organizationId);
    if (!acting.userId) {
      throw new BadRequestException(
        'Cannot attribute this submission — your organization must have at least one user with the "owner" role.',
      );
    }
    return acting.userId;
  }

  @Get(':formType/export.csv')
  @RequirePermission('evidence', 'read')
  @AuditRead()
  @ApiOperation({
    summary: 'Export form submissions to CSV',
    description: 'Export all form submissions for an organization as CSV',
  })
  @Header('Content-Type', 'text/csv')
  async exportCsv(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Param('formType') formType: string,
    @Res() res: Response,
  ) {
    const csv = await this.evidenceFormsService.exportCsv({
      organizationId,
      authContext,
      formType,
    });

    const filename = `${formType}-submissions-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }
}
