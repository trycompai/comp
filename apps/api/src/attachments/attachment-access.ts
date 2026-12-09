import { AttachmentEntityType, db } from '@db';
import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthContext } from '../auth/types';
import { callerHasPermission } from './caller-permission';

type Permission = { resource: string; action: string };

/** Entity types the generic upload route accepts, with the write permission each needs. */
const GENERIC_UPLOAD_PERMISSION: Partial<
  Record<AttachmentEntityType, Permission>
> = {
  task: { resource: 'evidence', action: 'create' },
  vendor: { resource: 'vendor', action: 'update' },
  risk: { resource: 'risk', action: 'update' },
};

export const GENERIC_UPLOAD_ENTITY_TYPES = Object.keys(
  GENERIC_UPLOAD_PERMISSION,
) as AttachmentEntityType[];

/** Read permission of the resource that owns each attachment entity type. */
const READ_RESOURCE: Record<Exclude<AttachmentEntityType, 'comment'>, string> =
  {
    task: 'evidence',
    vendor: 'vendor',
    risk: 'risk',
    trust_nda: 'trust',
    task_item: 'task',
    background_check: 'member',
    employment_onboard: 'member',
    employment_offboard: 'member',
    offboarding_checklist: 'member',
  };

async function entityExists({
  organizationId,
  entityType,
  entityId,
}: {
  organizationId: string;
  entityType: AttachmentEntityType;
  entityId: string;
}): Promise<boolean> {
  const where = { id: entityId, organizationId };
  const select = { id: true };
  if (entityType === 'task') return !!(await db.task.findFirst({ where, select }));
  if (entityType === 'vendor')
    return !!(await db.vendor.findFirst({ where, select }));
  if (entityType === 'risk') return !!(await db.risk.findFirst({ where, select }));
  return false;
}

/**
 * Refuses a generic upload unless the entity type is one the route covers, the
 * caller holds that type's write permission, and the entity is in the org.
 */
export async function assertCanUploadAttachment({
  authContext,
  entityType,
  entityId,
}: {
  authContext: AuthContext;
  entityType: AttachmentEntityType;
  entityId: string;
}): Promise<void> {
  const permission = GENERIC_UPLOAD_PERMISSION[entityType];
  if (!permission) {
    throw new BadRequestException(
      `Attachments of type ${entityType} cannot be uploaded through this route`,
    );
  }
  if (!(await callerHasPermission({ authContext, ...permission }))) {
    throw new ForbiddenException(
      `Uploading a ${entityType} attachment requires ${permission.resource}:${permission.action}`,
    );
  }
  const exists = await entityExists({
    organizationId: authContext.organizationId,
    entityType,
    entityId,
  });
  if (!exists) throw new NotFoundException(`${entityType} not found`);
}

async function readResourceOf({
  organizationId,
  entityType,
  entityId,
}: {
  organizationId: string;
  entityType: AttachmentEntityType;
  entityId: string;
}): Promise<string | null> {
  if (entityType !== 'comment') return READ_RESOURCE[entityType];
  const comment = await db.comment.findFirst({
    where: { id: entityId, organizationId },
    select: { entityType: true },
  });
  return comment?.entityType ?? null;
}

/**
 * Refuses reading an attachment unless the caller holds read on the resource
 * that owns it. Unknown ids get the same not-found answer as the service.
 */
export async function assertCanReadAttachment({
  authContext,
  attachmentId,
}: {
  authContext: AuthContext;
  attachmentId: string;
}): Promise<void> {
  const { organizationId } = authContext;
  const attachment = await db.attachment.findFirst({
    where: { id: attachmentId, organizationId },
    select: { entityType: true, entityId: true },
  });
  if (!attachment) throw new BadRequestException('Attachment not found');
  const resource = await readResourceOf({ organizationId, ...attachment });
  const allowed =
    resource !== null &&
    (await callerHasPermission({ authContext, resource, action: 'read' })) &&
    // policy:read is also a portal permission; policy comment threads are app-only.
    (resource !== 'policy' ||
      (await callerHasPermission({ authContext, resource: 'app', action: 'read' })));
  if (!allowed) {
    throw new ForbiddenException(
      'You do not have access to the record this attachment belongs to',
    );
  }
}
