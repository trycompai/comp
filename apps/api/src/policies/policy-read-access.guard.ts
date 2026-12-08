import {
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { db } from '@db';
import { hasAppAccess } from '../auth/app-access';
import {
  PERMISSIONS_KEY,
  type RequiredPermission,
} from '../auth/permission.guard';
import type { AuthenticatedRequest } from '../auth/types';

interface PolicyReadRequest extends AuthenticatedRequest {
  params: { id?: string; versionId?: string };
  query: { versionId?: string };
  policyReadIds?: string[];
  policyReadVersions?: string[];
}

/** Undefined is administrative access; an empty array authorizes no policies. */
export const PolicyReadIds = createParamDecorator(
  (_: unknown, context: ExecutionContext): string[] | undefined =>
    context.switchToHttp().getRequest<PolicyReadRequest>().policyReadIds,
);

export const PolicyReadVersions = createParamDecorator(
  (_: unknown, context: ExecutionContext): string[] | undefined =>
    context.switchToHttp().getRequest<PolicyReadRequest>().policyReadVersions,
);

/**
 * Runs after authentication and RBAC. policy:read is also a portal permission,
 * so members without app access read only published policies in their audience
 * (the same rule as the employee portal), and only the current version.
 */
@Injectable()
export class PolicyReadAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const permissions = this.reflector.getAllAndOverride<RequiredPermission[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    const readsPolicies = permissions?.some(
      ({ resource, actions }) =>
        resource === 'policy' && actions.includes('read'),
    );
    if (!readsPolicies) return true;

    const request = context.switchToHttp().getRequest<PolicyReadRequest>();
    // Org credentials have already passed their scope checks in PermissionGuard.
    // MCP OAuth uses member auth and must keep its member's audience.
    if (
      request.isApiKey ||
      request.isServiceToken ||
      (request.isPlatformAdmin && !request.isMcpOAuth)
    ) {
      return true;
    }
    if (!request.userId) throw new ForbiddenException('Access denied');

    const member = await db.member.findFirst({
      where: {
        userId: request.userId,
        organizationId: request.organizationId,
        deactivated: false,
        isActive: true,
      },
      select: { id: true, department: true, role: true },
    });
    if (!member) throw new ForbiddenException('Access denied');

    if (await hasAppAccess(request.organizationId, member.role)) return true;

    const policies = await db.policy.findMany({
      where: {
        organizationId: request.organizationId,
        status: 'published',
        isArchived: false,
        archivedAt: null,
        OR: [
          { visibility: 'ALL' },
          {
            visibility: 'DEPARTMENT',
            visibleToDepartments: { has: member.department },
          },
        ],
      },
      select: { id: true, currentVersionId: true },
    });
    request.policyReadIds = policies.map(({ id }) => id);
    if (!request.params.id) return true;

    const policy = policies.find(({ id }) => id === request.params.id);
    if (!policy) throw new NotFoundException('Policy not found');

    request.policyReadVersions = policy.currentVersionId
      ? [policy.currentVersionId]
      : [];
    const versionId = request.params.versionId ?? request.query.versionId;
    if (versionId && !request.policyReadVersions.includes(versionId)) {
      throw new NotFoundException('Policy not found');
    }
    return true;
  }
}
