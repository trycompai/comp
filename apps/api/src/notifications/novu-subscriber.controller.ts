import { Controller, ForbiddenException, Get, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { AuthContext } from '../auth/auth-context.decorator';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { RequirePermission } from '../auth/require-permission.decorator';
import { SessionOnlyGuard } from '../auth/session-only.guard';
import type { AuthContext as AuthContextType } from '../auth/types';
import { SkipAuditLog } from '../audit/skip-audit-log.decorator';
import {
  NovuSubscriberService,
  type NovuSubscriberCredentials,
} from './novu-subscriber.service';

/**
 * Browser-only helper for the in-app notification inbox. Excluded from the
 * OpenAPI spec so it never becomes an MCP tool.
 */
@ApiExcludeController()
@Controller({ path: 'notifications', version: '1' })
@UseGuards(HybridAuthGuard, SessionOnlyGuard, PermissionGuard)
@RequirePermission('app', 'read')
export class NovuSubscriberController {
  constructor(private readonly novuSubscriberService: NovuSubscriberService) {}

  @Get('subscriber')
  @SkipAuditLog()
  async getSubscriber(
    @AuthContext() auth: AuthContextType,
  ): Promise<NovuSubscriberCredentials> {
    if (auth.authType !== 'session' || !auth.userId) {
      throw new ForbiddenException(
        'This endpoint is only available for user-authenticated requests.',
      );
    }
    return this.novuSubscriberService.getCredentials({
      userId: auth.userId,
      organizationId: auth.organizationId,
    });
  }
}
