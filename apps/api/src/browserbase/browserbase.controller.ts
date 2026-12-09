import { TaskFrequency } from '@db';
import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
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
import type { Response } from 'express';
import { AuthContext, OrganizationId } from '../auth/auth-context.decorator';
import type { AuthContext as AuthContextType } from '../auth/types';
import { callerHasPermission } from '../attachments/caller-permission';
import {
  redactAutomationRunsEvidence,
  redactBrowserRunEvidence,
} from './browser-run-evidence';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequireAnyPermission } from '../auth/require-any-permission.decorator';
import { RequirePermission } from '../auth/require-permission.decorator';
import { BrowserbaseService } from './browserbase.service';
import {
  AnalyzeLoginDto,
  AnalyzeLoginResponseDto,
  AuthStatusResponseDto,
  BrowserAutomationResponseDto,
  BrowserAutomationRunResponseDto,
  CheckAuthDto,
  CloseSessionDto,
  ContextResponseDto,
  CreateBrowserAutomationDraftDto,
  CreateBrowserAutomationDto,
  CreateSessionDto,
  ExecuteAutomationSessionDto,
  NavigateToUrlDto,
  RunAutomationResponseDto,
  SessionResponseDto,
  SetTaskScheduleDto,
  TestInstructionDto,
  TestInstructionResponseDto,
  UpdateBrowserAutomationDraftDto,
  UpdateBrowserAutomationDto,
} from './dto/browserbase.dto';

@ApiTags('Browserbase')
@Controller({ path: 'browserbase', version: '1' })
@UseGuards(HybridAuthGuard, PermissionGuard)
@ApiSecurity('apikey')
export class BrowserbaseController {
  constructor(private readonly browserbaseService: BrowserbaseService) {}

  // ===== Login Analysis =====

  @Post('analyze-login')
  @RequirePermission('integration', 'create')
  @ApiOperation({
    summary: 'Analyze a vendor sign-in page',
    description:
      'Opens the vendor sign-in page in a throwaway cloud browser and detects which login methods it supports, so the connect flow can recommend the most reliable setup. Reads a public page only — no credentials. Always degrades to a manual fallback.',
  })
  @ApiBody({ type: AnalyzeLoginDto })
  @ApiResponse({ status: 201, type: AnalyzeLoginResponseDto })
  async analyzeLogin(
    @Body() dto: AnalyzeLoginDto,
  ): Promise<AnalyzeLoginResponseDto> {
    return this.browserbaseService.analyzeLogin(dto.url);
  }

  // ===== Organization Context =====

  @Post('org-context')
  @RequirePermission('integration', 'create')
  @ApiOperation({
    summary: 'Get or create organization browser context',
    description:
      'Gets the existing browser context for the org or creates a new one',
  })
  @ApiResponse({
    status: 201,
    description: 'Context retrieved or created',
    type: ContextResponseDto,
  })
  async getOrCreateOrgContext(
    @OrganizationId() organizationId: string,
  ): Promise<ContextResponseDto> {
    return await this.browserbaseService.getOrCreateOrgContext(organizationId);
  }

  @Get('org-context')
  @RequirePermission('integration', 'read')
  @ApiOperation({
    summary: 'Get organization browser context status',
    description: 'Gets the current browser context for the org if it exists',
  })
  @ApiResponse({
    status: 200,
    description: 'Context status',
  })
  async getOrgContextStatus(
    @OrganizationId() organizationId: string,
  ): Promise<{ hasContext: boolean; contextId?: string }> {
    const context = await this.browserbaseService.getOrgContext(organizationId);
    return {
      hasContext: !!context,
      contextId: context?.contextId,
    };
  }

  // ===== Session Management =====

  @Post('session')
  @RequirePermission('integration', 'update')
  @ApiOperation({
    summary: 'Create a new browser session',
    description: 'Creates a new browser session using the org context',
  })
  @ApiResponse({
    status: 201,
    description: 'Session created',
    type: SessionResponseDto,
  })
  async createSession(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateSessionDto,
  ): Promise<SessionResponseDto> {
    return await this.browserbaseService.createSessionForOrg(
      organizationId,
      dto.contextId,
    );
  }

  @Post('session/close')
  // Live automation runs and step tests (task:update) close their own sessions.
  @RequireAnyPermission(
    { resource: 'integration', actions: ['update'] },
    { resource: 'task', actions: ['update'] },
  )
  @ApiOperation({
    summary: 'Close a browser session',
  })
  @ApiResponse({
    status: 200,
    description: 'Session closed',
  })
  async closeSession(
    @OrganizationId() organizationId: string,
    @Body() dto: CloseSessionDto,
  ): Promise<{ success: boolean }> {
    await this.browserbaseService.closeSessionForOrg(
      organizationId,
      dto.sessionId,
    );
    return { success: true };
  }

  // ===== Browser Navigation =====

  @Post('navigate')
  // Moving a live session steers a browser that may hold a signed-in session,
  // so it is a write on the org's integration state — read-level access cannot
  // do it.
  @RequirePermission('integration', 'update')
  @ApiOperation({
    summary: 'Navigate to a URL',
    description: 'Navigates the browser session to the specified URL',
  })
  @ApiResponse({
    status: 200,
    description: 'Navigation result',
  })
  async navigateToUrl(
    @OrganizationId() organizationId: string,
    @Body() dto: NavigateToUrlDto,
  ): Promise<{ success: boolean; error?: string }> {
    return await this.browserbaseService.navigateToUrlForOrg(
      organizationId,
      dto.sessionId,
      dto.url,
    );
  }

  @Post('check-auth')
  @RequirePermission('integration', 'update')
  @ApiOperation({
    summary: 'Check authentication status',
    description: 'Checks if the user is logged in on the specified site',
  })
  @ApiResponse({
    status: 200,
    description: 'Auth status',
    type: AuthStatusResponseDto,
  })
  async checkAuth(
    @OrganizationId() organizationId: string,
    @Body() dto: CheckAuthDto,
  ): Promise<AuthStatusResponseDto> {
    return await this.browserbaseService.checkLoginStatusForOrg(
      organizationId,
      dto.sessionId,
      dto.url,
    );
  }

  // ===== Browser Automations CRUD =====

  @Post('automations')
  @RequirePermission('task', 'create')
  @ApiOperation({
    summary: 'Create a browser automation',
  })
  @ApiResponse({
    status: 201,
    description: 'Automation created',
    type: BrowserAutomationResponseDto,
  })
  async createAutomation(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateBrowserAutomationDto,
  ): Promise<BrowserAutomationResponseDto> {
    return (await this.browserbaseService.createBrowserAutomation(
      dto,
      organizationId,
    )) as BrowserAutomationResponseDto;
  }

  @Post('automations/test')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Test an instruction before saving',
    description:
      'Runs a not-yet-saved instruction against the connection’s live session so the user can watch it work before committing it to the schedule. Nothing is persisted. Returns a run handle to subscribe to for live steps and the final result.',
  })
  @ApiBody({ type: TestInstructionDto })
  @ApiResponse({ status: 201, type: TestInstructionResponseDto })
  async testInstruction(
    @OrganizationId() organizationId: string,
    @Body() dto: TestInstructionDto,
  ): Promise<TestInstructionResponseDto> {
    return this.browserbaseService.testInstruction({
      organizationId,
      taskId: dto.taskId,
      profileId: dto.profileId,
      targetUrl: dto.targetUrl,
      instruction: dto.instruction,
      evaluationCriteria: dto.evaluationCriteria,
    });
  }

  @Get('automations/task/:taskId')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get all browser automations for a task',
    description:
      'Run screenshots, evaluations and logs are evidence: callers without evidence:read get them as null.',
  })
  @ApiParam({ name: 'taskId', description: 'Task ID' })
  @ApiResponse({
    status: 200,
    description: 'List of automations',
    type: [BrowserAutomationResponseDto],
  })
  async getAutomationsForTask(
    @Param('taskId') taskId: string,
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
  ): Promise<BrowserAutomationResponseDto[]> {
    const automations =
      await this.browserbaseService.getAutomationsWithPresignedUrls(
        taskId,
        organizationId,
      );
    if (await this.canReadEvidence(authContext)) {
      return automations as BrowserAutomationResponseDto[];
    }
    return automations.map(
      redactAutomationRunsEvidence,
    ) as BrowserAutomationResponseDto[];
  }

  @Get('automations/:automationId')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get a browser automation by ID',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({
    status: 200,
    description: 'Automation details',
    type: BrowserAutomationResponseDto,
  })
  async getAutomation(
    @Param('automationId') automationId: string,
    @OrganizationId() organizationId: string,
  ): Promise<BrowserAutomationResponseDto | null> {
    return (await this.browserbaseService.getBrowserAutomation(
      automationId,
      organizationId,
    )) as BrowserAutomationResponseDto | null;
  }

  @Patch('automations/:automationId')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Update a browser automation',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({
    status: 200,
    description: 'Automation updated',
    type: BrowserAutomationResponseDto,
  })
  async updateAutomation(
    @Param('automationId') automationId: string,
    @OrganizationId() organizationId: string,
    @Body() dto: UpdateBrowserAutomationDto,
  ): Promise<BrowserAutomationResponseDto> {
    return (await this.browserbaseService.updateBrowserAutomation(
      automationId,
      dto,
      organizationId,
    )) as BrowserAutomationResponseDto;
  }

  @Patch('automations/task/:taskId/schedule')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Set the schedule for every browser automation on a task',
  })
  @ApiParam({ name: 'taskId', description: 'Task ID' })
  @ApiResponse({ status: 200, description: 'Task schedule updated' })
  async setTaskSchedule(
    @Param('taskId') taskId: string,
    @OrganizationId() organizationId: string,
    @Body() dto: SetTaskScheduleDto,
  ): Promise<{ success: boolean; scheduleFrequency: TaskFrequency }> {
    const result = await this.browserbaseService.setTaskSchedule(
      taskId,
      dto.scheduleFrequency,
      organizationId,
    );
    return { success: true, scheduleFrequency: result.scheduleFrequency };
  }

  @Delete('automations/:automationId')
  @RequirePermission('task', 'delete')
  @ApiOperation({
    summary: 'Delete a browser automation',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({
    status: 200,
    description: 'Automation deleted',
  })
  async deleteAutomation(
    @Param('automationId') automationId: string,
    @OrganizationId() organizationId: string,
  ): Promise<{ success: boolean }> {
    await this.browserbaseService.deleteBrowserAutomation(
      automationId,
      organizationId,
    );
    return { success: true };
  }

  // ===== Automation Drafts (in-progress, unsaved) =====

  @Get('automations/task/:taskId/drafts')
  @RequirePermission('task', 'read')
  @ApiOperation({ summary: 'List in-progress automation drafts for a task' })
  @ApiParam({ name: 'taskId', description: 'Task ID' })
  async listDrafts(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
  ) {
    return this.browserbaseService.listAutomationDrafts(taskId, organizationId);
  }

  @Post('automation-drafts')
  @RequirePermission('task', 'create')
  @ApiOperation({ summary: 'Create an in-progress automation draft' })
  @ApiBody({ type: CreateBrowserAutomationDraftDto })
  async createDraft(
    @OrganizationId() organizationId: string,
    @Body() dto: CreateBrowserAutomationDraftDto,
  ) {
    return this.browserbaseService.createAutomationDraft(dto, organizationId);
  }

  @Patch('automation-drafts/:draftId')
  @RequirePermission('task', 'update')
  @ApiOperation({ summary: 'Autosave an in-progress automation draft' })
  @ApiParam({ name: 'draftId', description: 'Draft ID' })
  @ApiBody({ type: UpdateBrowserAutomationDraftDto })
  async updateDraft(
    @OrganizationId() organizationId: string,
    @Param('draftId') draftId: string,
    @Body() dto: UpdateBrowserAutomationDraftDto,
  ) {
    return this.browserbaseService.updateAutomationDraft(
      draftId,
      dto,
      organizationId,
    );
  }

  @Delete('automation-drafts/:draftId')
  @RequirePermission('task', 'delete')
  @ApiOperation({ summary: 'Discard an in-progress automation draft' })
  @ApiParam({ name: 'draftId', description: 'Draft ID' })
  async deleteDraft(
    @OrganizationId() organizationId: string,
    @Param('draftId') draftId: string,
  ): Promise<{ success: boolean }> {
    await this.browserbaseService.deleteAutomationDraft(
      draftId,
      organizationId,
    );
    return { success: true };
  }

  // ===== Automation Execution =====

  @Post('automations/:automationId/start-live')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Start automation with live view',
    description:
      'Creates a session and returns live view URL for watching execution',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({
    status: 200,
    description: 'Session started with live view URL',
  })
  async startAutomationLive(
    @Param('automationId') automationId: string,
    @OrganizationId() organizationId: string,
  ): Promise<{
    runId: string;
    sessionId: string;
    liveViewUrl: string;
    error?: string;
    needsReauth?: boolean;
  }> {
    return await this.browserbaseService.startAutomationWithLiveView(
      automationId,
      organizationId,
    );
  }

  @Post('automations/:automationId/execute')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Execute automation on existing session',
    description: 'Runs the automation on a pre-created session',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiBody({ type: ExecuteAutomationSessionDto })
  @ApiResponse({
    status: 200,
    description: 'Execution result',
  })
  async executeAutomationOnSession(
    @Param('automationId') automationId: string,
    @Body() body: ExecuteAutomationSessionDto,
    @OrganizationId() organizationId: string,
  ): Promise<{
    success: boolean;
    screenshotUrl?: string;
    error?: string;
    needsReauth?: boolean;
  }> {
    // The session is client-supplied — confirm it belongs to this org before we
    // drive an automation on it (cross-tenant IDOR guard).
    await this.browserbaseService.assertSessionOwnedByOrg(
      organizationId,
      body.sessionId,
    );
    return await this.browserbaseService.executeAutomationOnSession(
      automationId,
      body.runId,
      body.sessionId,
      organizationId,
    );
  }

  @Post('automations/:automationId/execute-live')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Execute automation on a session with live step streaming',
    description:
      'Runs the automation on a pre-created session as a background task so the ' +
      'live view can stream the AI’s steps. Returns a run handle to subscribe to.',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiBody({ type: ExecuteAutomationSessionDto })
  @ApiResponse({ status: 200, description: 'Run handle for realtime steps' })
  async executeAutomationLive(
    @Param('automationId') automationId: string,
    @Body() body: ExecuteAutomationSessionDto,
    @OrganizationId() organizationId: string,
  ): Promise<{ runId: string; publicAccessToken: string }> {
    // The session is client-supplied — confirm it belongs to this org first.
    await this.browserbaseService.assertSessionOwnedByOrg(
      organizationId,
      body.sessionId,
    );
    return await this.browserbaseService.startLiveAutomationExecution({
      automationId,
      runId: body.runId,
      sessionId: body.sessionId,
      organizationId,
    });
  }

  @Post('automations/:automationId/run')
  @RequirePermission('task', 'update')
  @ApiOperation({
    summary: 'Run a browser automation',
    description: 'Executes the automation and returns the result',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({
    status: 200,
    description: 'Run result',
    type: RunAutomationResponseDto,
  })
  async runAutomation(
    @Param('automationId') automationId: string,
    @OrganizationId() organizationId: string,
  ): Promise<RunAutomationResponseDto> {
    return await this.browserbaseService.runBrowserAutomation(
      automationId,
      organizationId,
    );
  }

  // ===== Run History =====

  @Get('automations/:automationId/runs')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get run history for an automation',
    description:
      'Screenshots, evaluations and logs are evidence: callers without evidence:read get them as null.',
  })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({
    status: 200,
    description: 'List of runs',
    type: [BrowserAutomationRunResponseDto],
  })
  async getAutomationRuns(
    @Param('automationId') automationId: string,
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
  ): Promise<BrowserAutomationRunResponseDto[]> {
    const runs = await this.browserbaseService.getAutomationRuns(
      automationId,
      20,
      organizationId,
    );
    if (await this.canReadEvidence(authContext)) {
      return runs as BrowserAutomationRunResponseDto[];
    }
    return runs.map((run) =>
      redactBrowserRunEvidence(run),
    ) as BrowserAutomationRunResponseDto[];
  }

  @Get('runs/:runId')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get a specific run by ID',
    description:
      'Screenshots, evaluations and logs are evidence: callers without evidence:read get run metadata only, with those fields null.',
  })
  @ApiParam({ name: 'runId', description: 'Run ID' })
  @ApiResponse({
    status: 200,
    description: 'Run details',
    type: BrowserAutomationRunResponseDto,
  })
  async getRunById(
    @Param('runId') runId: string,
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
  ): Promise<BrowserAutomationRunResponseDto | null> {
    const run = await this.browserbaseService.getRunWithPresignedUrl(
      runId,
      organizationId,
    );
    if (!run || (await this.canReadEvidence(authContext))) {
      return run as BrowserAutomationRunResponseDto | null;
    }
    return redactBrowserRunEvidence(run) as BrowserAutomationRunResponseDto;
  }

  @Get('runs/:runId/screenshot')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Redirect to a freshly signed screenshot URL',
    description:
      'Issues a 302 redirect to a newly signed S3 URL so "Open full size" links never serve an expired URL. Pass ?download=true to force a download. Requires evidence:read.',
  })
  @ApiParam({ name: 'runId', description: 'Run ID' })
  @ApiResponse({ status: 302, description: 'Redirect to signed S3 URL' })
  @ApiResponse({ status: 403, description: 'Caller lacks evidence:read' })
  @ApiResponse({ status: 404, description: 'Run or screenshot not found' })
  async redirectToScreenshot(
    @Param('runId') runId: string,
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Res() res: Response,
    @Query('download') download?: string,
  ): Promise<void> {
    if (!(await this.canReadEvidence(authContext))) {
      throw new ForbiddenException(
        'Run screenshots are evidence and require evidence:read',
      );
    }
    const url = await this.browserbaseService.getScreenshotRedirectUrl({
      runId,
      organizationId,
      download: download === 'true' || download === '1',
    });
    res.redirect(302, url);
  }

  private canReadEvidence(authContext: AuthContextType): Promise<boolean> {
    return callerHasPermission({
      authContext,
      resource: 'evidence',
      action: 'read',
    });
  }
}
