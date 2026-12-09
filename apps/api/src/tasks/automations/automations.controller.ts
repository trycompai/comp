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
import {
  AuthContext,
  OrganizationId,
} from '../../auth/auth-context.decorator';
import { HybridAuthGuard } from '../../auth/hybrid-auth.guard';
import { PermissionGuard } from '../../auth/permission.guard';
import {
  RequirePermission,
  RequirePermissions,
} from '../../auth/require-permission.decorator';
import type { AuthContext as AuthContextType } from '../../auth/types';
import { TasksService } from '../tasks.service';
import { AutomationsService } from './automations.service';
import { canReadSecrets } from './can-read-secrets';
import { callerHasPermission } from '../../attachments/caller-permission';
import { redactEvidenceAutomationRun } from './run-evidence';
import { CreateVersionDto } from './dto/create-version.dto';
import { UpdateAutomationDto } from './dto/update-automation.dto';
import { AUTOMATION_OPERATIONS } from './schemas/automation-operations';
import { CREATE_AUTOMATION_RESPONSES } from './schemas/create-automation.responses';
import { UPDATE_AUTOMATION_RESPONSES } from './schemas/update-automation.responses';

@ApiTags('Task Automations')
@Controller({ path: 'tasks/:taskId/automations', version: '1' })
@UseGuards(HybridAuthGuard, PermissionGuard)
@ApiSecurity('apikey')
export class AutomationsController {
  constructor(
    private readonly automationsService: AutomationsService,
    private readonly tasksService: TasksService,
  ) {}

  @Get()
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get all automations for a task',
    description: 'Retrieve all automations for a specific task',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier',
    example: 'tsk_abc123def456',
  })
  @ApiResponse({
    status: 200,
    description: 'Automations retrieved successfully',
  })
  async getTaskAutomations(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
  ) {
    // Verify task access first
    await this.tasksService.verifyTaskAccess(organizationId, taskId);

    return this.automationsService.findByTaskId(taskId);
  }

  @Get(':automationId')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get automation details',
    description: 'Retrieve details for a specific automation',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier',
    example: 'tsk_abc123def456',
  })
  @ApiParam({
    name: 'automationId',
    description: 'Unique automation identifier',
    example: 'auto_abc123def456',
  })
  @ApiResponse({
    status: 200,
    description: 'Automation details retrieved successfully',
  })
  async getAutomation(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @Param('automationId') automationId: string,
  ) {
    // Verify task access first
    await this.tasksService.verifyTaskAccess(organizationId, taskId);

    return this.automationsService.findById({
      organizationId,
      taskId,
      automationId,
    });
  }

  @Post()
  @RequirePermission('task', 'create')
  @ApiOperation(AUTOMATION_OPERATIONS.createAutomation)
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier',
    example: 'tsk_abc123def456',
  })
  @ApiResponse(CREATE_AUTOMATION_RESPONSES[201])
  @ApiResponse(CREATE_AUTOMATION_RESPONSES[400])
  @ApiResponse(CREATE_AUTOMATION_RESPONSES[401])
  @ApiResponse(CREATE_AUTOMATION_RESPONSES[404])
  async createAutomation(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
  ) {
    // Verify task access first
    await this.tasksService.verifyTaskAccess(organizationId, taskId);

    return this.automationsService.create(organizationId, taskId);
  }

  @Patch(':automationId')
  @RequirePermission('task', 'update')
  @ApiOperation(AUTOMATION_OPERATIONS.updateAutomation)
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier',
    example: 'tsk_abc123def456',
  })
  @ApiParam({
    name: 'automationId',
    description: 'Unique automation identifier',
    example: 'auto_abc123def456',
  })
  @ApiResponse(UPDATE_AUTOMATION_RESPONSES[200])
  @ApiResponse(UPDATE_AUTOMATION_RESPONSES[400])
  @ApiResponse(UPDATE_AUTOMATION_RESPONSES[401])
  @ApiResponse(UPDATE_AUTOMATION_RESPONSES[404])
  async updateAutomation(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @Param('automationId') automationId: string,
    @Body() updateAutomationDto: UpdateAutomationDto,
    @AuthContext() authContext: AuthContextType,
  ) {
    // Verify task access first
    await this.tasksService.verifyTaskAccess(organizationId, taskId);

    // Enabling schedules the latest version, and the executor hands that
    // script `getSecret` over every org secret. Disabling and metadata edits
    // start nothing, so they stay on task:update.
    if (
      updateAutomationDto.isEnabled === true &&
      !(await canReadSecrets(authContext))
    ) {
      throw new ForbiddenException(
        'Enabling an automation requires secret:read',
      );
    }

    return this.automationsService.update({
      organizationId,
      taskId,
      automationId,
      updateAutomationDto,
    });
  }

  @Delete(':automationId')
  @RequirePermission('task', 'delete')
  @ApiOperation({
    summary: 'Delete an automation',
    description: 'Delete a specific automation and all its associated data',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Unique task identifier',
    example: 'tsk_abc123def456',
  })
  @ApiParam({
    name: 'automationId',
    description: 'Unique automation identifier',
    example: 'auto_abc123def456',
  })
  @ApiResponse({
    status: 200,
    description: 'Automation deleted successfully',
  })
  async deleteAutomation(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @Param('automationId') automationId: string,
  ) {
    // Verify task access first
    await this.tasksService.verifyTaskAccess(organizationId, taskId);

    return this.automationsService.delete({
      organizationId,
      taskId,
      automationId,
    });
  }

  @Get(':automationId/runs')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get all runs for a specific automation',
    description:
      'Retrieve all runs for a specific automation. Logs, output and evaluations are evidence: callers without evidence:read get them as null.',
  })
  @ApiParam({ name: 'taskId', description: 'Task ID' })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiResponse({ status: 200, description: 'Runs retrieved successfully' })
  async getAutomationRuns(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @Param('automationId') automationId: string,
    @AuthContext() authContext: AuthContextType,
  ) {
    await this.tasksService.verifyTaskAccess(organizationId, taskId);
    const runs = await this.automationsService.findRunsByAutomationId({
      organizationId,
      taskId,
      automationId,
    });
    const canReadEvidence = await callerHasPermission({
      authContext,
      resource: 'evidence',
      action: 'read',
    });
    return canReadEvidence ? runs : runs.map(redactEvidenceAutomationRun);
  }

  @Get(':automationId/versions')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get all versions for an automation',
    description: 'Retrieve all published versions of an automation script',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Task ID',
  })
  @ApiParam({
    name: 'automationId',
    description: 'Automation ID',
  })
  @ApiResponse({
    status: 200,
    description: 'Versions retrieved successfully',
    schema: {
      type: 'object',
      properties: {
        success: { type: 'boolean' },
        versions: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              version: { type: 'number' },
              scriptKey: { type: 'string' },
              changelog: { type: 'string', nullable: true },
              publishedBy: { type: 'string', nullable: true },
              createdAt: { type: 'string', format: 'date-time' },
            },
          },
        },
      },
    },
  })
  async getAutomationVersions(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @Param('automationId') automationId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    await this.tasksService.verifyTaskAccess(organizationId, taskId);
    const parsedLimit = limit ? parseInt(limit) : undefined;
    const parsedOffset = offset ? parseInt(offset) : undefined;
    return this.automationsService.listVersions({
      organizationId,
      taskId,
      automationId,
      limit: parsedLimit,
      offset: parsedOffset,
    });
  }

  @Post(':automationId/versions')
  // A published version runs on the schedule and can call `getSecret` for any
  // org secret, so recording one requires secret:read as well.
  @RequirePermissions([
    { resource: 'task', actions: ['update'] },
    { resource: 'secret', actions: ['read'] },
  ])
  @ApiOperation({
    summary: 'Create a published version record for an automation',
  })
  @ApiParam({ name: 'taskId', description: 'Task ID' })
  @ApiParam({ name: 'automationId', description: 'Automation ID' })
  @ApiBody({ type: CreateVersionDto })
  async createVersion(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @Param('automationId') automationId: string,
    @Body() body: CreateVersionDto,
  ) {
    await this.tasksService.verifyTaskAccess(organizationId, taskId);
    return this.automationsService.createVersion({
      organizationId,
      taskId,
      automationId,
      data: body,
    });
  }

  // ==================== AUTOMATION RUNS (per task) ====================

  @Get('runs')
  @RequirePermission('task', 'read')
  @ApiOperation({
    summary: 'Get all automation runs for a task',
    description:
      'Retrieve all evidence automation runs across automations for a specific task. Logs, output and evaluations are evidence: callers without evidence:read get them as null.',
  })
  @ApiParam({
    name: 'taskId',
    description: 'Task ID',
    example: 'tsk_abc123def456',
  })
  @ApiResponse({
    status: 200,
    description: 'Automation runs retrieved successfully',
    content: {
      'application/json': {
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', example: 'ear_abc123def456' },
              status: {
                type: 'string',
                enum: ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'],
              },
              trigger: {
                type: 'string',
                enum: ['MANUAL', 'SCHEDULED', 'EVENT'],
              },
              createdAt: { type: 'string', format: 'date-time' },
              completedAt: {
                type: 'string',
                format: 'date-time',
                nullable: true,
              },
              error: { type: 'object', nullable: true },
            },
          },
        },
      },
    },
  })
  async getTaskAutomationRuns(
    @OrganizationId() organizationId: string,
    @Param('taskId') taskId: string,
    @AuthContext() authContext: AuthContextType,
  ) {
    // Verify task access first
    await this.tasksService.verifyTaskAccess(organizationId, taskId);
    const runs = await this.tasksService.getTaskAutomationRuns(
      organizationId,
      taskId,
    );
    const canReadEvidence = await callerHasPermission({
      authContext,
      resource: 'evidence',
      action: 'read',
    });
    return canReadEvidence ? runs : runs.map(redactEvidenceAutomationRun);
  }
}
