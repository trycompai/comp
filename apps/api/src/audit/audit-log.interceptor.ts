import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuditLogEntityType, db, Prisma } from '@db';
import { Observable, from, switchMap, tap } from 'rxjs';
import { PERMISSIONS_KEY, RequiredPermission } from '../auth/permission.guard';
import { AuthenticatedRequest } from '../auth/types';
import { ActingUserResolver } from '../auth/acting-user.service';
import { AUDIT_READ_KEY, SKIP_AUDIT_LOG_KEY } from './skip-audit-log.decorator';
import {
  MEMBER_REF_FIELDS,
  MUTATION_METHODS,
  REDACT_BODY_RESOURCES,
  RESOURCE_TO_ENTITY_TYPE,
} from './audit-log.constants';
import {
  type AuditContextOverride,
  type ChangesRecord,
  boundAuditValue,
  buildChanges,
  buildDescription,
  extractActionDescription,
  extractCommentContext,
  extractDownloadDescription,
  extractEntityId,
  extractFindingDescription,
  extractPolicyActionDescription,
  extractVersionDescription,
} from './audit-log.utils';
import {
  buildRelationMappingChanges,
  fetchCurrentValues,
  resolveMemberNames,
} from './audit-log.resolvers';

@Injectable()
export class AuditLogInterceptor implements NestInterceptor {
  private readonly logger = new Logger(AuditLogInterceptor.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly actingUser: ActingUserResolver,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const method = request.method;

    const isAuditRead = this.reflector.getAllAndOverride<boolean>(
      AUDIT_READ_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!MUTATION_METHODS.has(method) && !isAuditRead) {
      return next.handle();
    }

    if (this.shouldSkip(context)) {
      return next.handle();
    }

    const requiredPermissions = this.reflector.getAllAndOverride<
      RequiredPermission[]
    >(PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    if (!requiredPermissions?.length) {
      return next.handle();
    }

    const { organizationId, impersonatedBy } = request;
    if (!organizationId) {
      return next.handle();
    }

    const { resource, actions } = requiredPermissions[0];

    // Read-only endpoints that use a mutation HTTP verb (e.g. `POST .../list` or
    // `POST .../status` that carry a filter body) declare exactly `['read']`.
    // The method-derived verb below would log them as "Created X" on every page
    // load, so skip them — a required permission of only `read` is definitionally
    // not a mutation. `@AuditRead` opts a read endpoint back into logging.
    // Only skip when EVERY declared permission is read-only: an endpoint with
    // multiple requirements (e.g. [read, create]) still performs a mutation.
    if (
      !isAuditRead &&
      requiredPermissions.every(
        (permission) =>
          permission.actions.length === 1 && permission.actions[0] === 'read',
      )
    ) {
      return next.handle();
    }

    // Derive the actual action from the HTTP method rather than using the first
    // permission action. This is important when a controller declares multiple
    // actions (e.g. ['create','read','update','delete']) at the class level.
    const METHOD_TO_ACTION: Record<string, string> = {
      POST: 'create',
      GET: 'read',
      PATCH: 'update',
      PUT: 'update',
      DELETE: 'delete',
    };
    const action = METHOD_TO_ACTION[method] ?? actions[0];

    if (resource === 'audit') {
      return next.handle();
    }

    const requestBody = (request as any).body as
      | Record<string, unknown>
      | undefined;
    const entityId = (request as any).params?.id as string | undefined;
    const isUpdate =
      (method === 'PATCH' || method === 'PUT') && requestBody && entityId;

    const safePreFlightPromise = this.preflight(
      request.url,
      method,
      resource,
      requestBody,
      entityId,
      isUpdate ? Object.keys(requestBody) : null,
      organizationId,
    ).catch((err) => {
      this.logger.error(
        'Audit preflight failed, proceeding without pre-flight data',
        err,
      );
      return {
        previousValues: null,
        memberNames: {} as Record<string, string>,
        relationMappingResult: null,
      };
    });

    // Resolve who to attribute this mutation to. Session / service-token-acting
    // callers already have req.userId (zero-cost). API-key callers don't — resolve
    // the responsible user (key creator, else org owner) so the action is still
    // audited and attributed to a real person instead of being silently dropped.
    const actorPromise: Promise<{
      userId: string | null;
      memberId: string | undefined;
      // Provenance marker for non-session callers (e.g. `via API key "CI"`),
      // recorded in the audit trail so an owner-fallback / creator attribution
      // isn't mistaken for the user personally acting in a session.
      callerLabel: string | undefined;
    }> = request.userId
      ? Promise.resolve({
          userId: request.userId,
          memberId: request.memberId,
          callerLabel: undefined,
        })
      : this.actingUser
          .resolve(request, organizationId)
          .then((a) => ({
            userId: a.userId,
            memberId: a.memberId,
            callerLabel: a.callerLabel,
          }))
          .catch((err) => {
            this.logger.error('Audit actor resolution failed', err);
            return {
              userId: null,
              memberId: undefined,
              callerLabel: undefined,
            };
          });

    return from(Promise.all([safePreFlightPromise, actorPromise])).pipe(
      switchMap(([{ previousValues, memberNames, relationMappingResult }, actor]) =>
        next.handle().pipe(
          tap({
            next: (responseBody) => {
              // No attributable user (e.g. an org with zero owner-role members).
              // Skip logging rather than persist a null userId FK — mirrors the
              // resolver's soft-failure contract.
              if (!actor.userId) return;

              const commentCtx = extractCommentContext(
                request.url,
                method,
                requestBody,
              );

              let changes: ChangesRecord | null;
              const versionDesc = extractVersionDescription(
                request.url,
                method,
                responseBody,
                requestBody,
              );
              const actionDesc = extractActionDescription(request.url, method);
              const downloadDesc = extractDownloadDescription(
                request.url,
                method,
              );
              const policyActionDesc = extractPolicyActionDescription(
                request.url,
                method,
                requestBody,
              );
              const findingDesc = extractFindingDescription(
                request.url,
                method,
                resource,
                (request as { userRoles?: string[] }).userRoles,
              );
              let descriptionOverride: string | null =
                actionDesc ??
                versionDesc ??
                downloadDesc ??
                policyActionDesc ??
                findingDesc;

              const isAutomationUpdate =
                policyActionDesc &&
                /automations/.test(request.url) &&
                method === 'PATCH';
              const isAttachmentAction =
                policyActionDesc && /attachments/.test(request.url);

              if (
                commentCtx ||
                versionDesc ||
                (policyActionDesc && !isAutomationUpdate && !isAttachmentAction)
              ) {
                // Comments and version operations don't produce meaningful diffs
                // But preserve the comment/reason/changelog if provided in the request body
                const note = requestBody?.comment || requestBody?.changelog;
                const noteLabel = requestBody?.changelog
                  ? 'changelog'
                  : 'reason';
                changes =
                  note && typeof note === 'string'
                    ? {
                        [noteLabel]: {
                          previous: null,
                          current: boundAuditValue(note),
                        },
                      }
                    : null;
              } else if (isAttachmentAction) {
                // For attachments, show file details in the expandable section
                // Upload: file info in request body. Delete: file info in response body.
                const attachmentChanges: ChangesRecord = {};
                const fileName =
                  requestBody?.fileName ||
                  (responseBody && typeof responseBody === 'object'
                    ? (responseBody as Record<string, unknown>).fileName
                    : null);
                const fileType =
                  requestBody?.fileType ||
                  (responseBody && typeof responseBody === 'object'
                    ? (responseBody as Record<string, unknown>).fileType
                    : null);
                if (fileName)
                  attachmentChanges.file = {
                    previous: null,
                    current: fileName,
                  };
                if (fileType)
                  attachmentChanges.type = {
                    previous: null,
                    current: fileType,
                  };
                changes =
                  Object.keys(attachmentChanges).length > 0
                    ? attachmentChanges
                    : null;
              } else if (relationMappingResult) {
                changes = relationMappingResult.changes;
                descriptionOverride ??= relationMappingResult.description;
              } else if (REDACT_BODY_RESOURCES.has(resource)) {
                // Credential resources (e.g. the secret manager) carry their
                // secret in a generically-named field. Diffing the body would
                // land plaintext in a store readable with only app:read, which
                // bypasses <resource>:read. Record the action, not the payload.
                changes = null;
              } else {
                changes = requestBody
                  ? buildChanges(requestBody, previousValues, memberNames)
                  : null;
              }

              void this.persist(
                organizationId,
                actor.userId,
                actor.memberId,
                method,
                request.url,
                resource,
                action,
                request,
                responseBody,
                changes,
                commentCtx,
                descriptionOverride,
                impersonatedBy,
                actor.callerLabel,
              ).catch((err) => {
                this.logger.error('Failed to create audit log entry', err);
              });
            },
          }),
        ),
      ),
    );
  }

  private shouldSkip(context: ExecutionContext): boolean {
    return !!this.reflector.getAllAndOverride<boolean>(SKIP_AUDIT_LOG_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
  }

  private async preflight(
    url: string,
    method: string,
    resource: string,
    requestBody: Record<string, unknown> | undefined,
    entityId: string | undefined,
    updateFieldNames: string[] | null,
    organizationId: string,
  ) {
    const previousValues =
      updateFieldNames && entityId
        ? await fetchCurrentValues(resource, entityId, updateFieldNames)
        : null;

    const memberIds = new Set<string>();
    if (requestBody) {
      for (const field of Object.keys(MEMBER_REF_FIELDS)) {
        const newVal = requestBody[field];
        if (typeof newVal === 'string' && newVal) memberIds.add(newVal);
        const prevVal = previousValues?.[field];
        if (typeof prevVal === 'string' && prevVal) memberIds.add(prevVal);
      }
    }
    const memberNames = await resolveMemberNames({
      memberIds: [...memberIds],
      organizationId,
    });

    const relationMappingResult = await buildRelationMappingChanges(
      url,
      method,
      requestBody,
      entityId,
    );

    return { previousValues, memberNames, relationMappingResult };
  }

  private async persist(
    organizationId: string,
    userId: string,
    memberId: string | undefined,
    method: string,
    path: string,
    resource: string,
    action: string,
    request: AuthenticatedRequest,
    responseBody: unknown,
    changes: ChangesRecord | null,
    commentContext: AuditContextOverride | null,
    descriptionOverride: string | null,
    impersonatedBy?: string,
    callerLabel?: string,
  ): Promise<void> {
    const entityType =
      commentContext?.entityType ?? RESOURCE_TO_ENTITY_TYPE[resource] ?? null;
    const entityId =
      commentContext?.entityId ??
      extractEntityId(request, method, responseBody);
    const description =
      commentContext?.description ??
      descriptionOverride ??
      buildDescription(method, action, resource);

    const auditData: Record<string, unknown> = {
      action: description,
      method,
      path,
      resource,
      permission: action,
    };
    if (changes) {
      auditData.changes = changes;
    }
    if (impersonatedBy) {
      auditData.impersonatedBy = impersonatedBy;
    }
    // Record automated-caller provenance (e.g. 'via API key "CI Pipeline"') so an
    // owner-fallback / key-creator attribution isn't read as the user personally
    // acting in a session — preserves non-repudiation of the audit trail.
    if (callerLabel) {
      auditData.via = callerLabel;
    }

    const finalDescription = `${impersonatedBy ? '[Impersonated] ' : ''}${description}${
      callerLabel ? ` [${callerLabel}]` : ''
    }`;

    await db.auditLog.create({
      data: {
        organizationId,
        userId,
        memberId: memberId ?? null,
        entityType,
        entityId,
        description: finalDescription,
        data: auditData as Prisma.InputJsonValue,
      },
    });
  }
}
