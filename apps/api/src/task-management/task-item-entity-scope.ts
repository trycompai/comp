import { db } from '@db';

export async function findTaskItemEntityName({
  entityType,
  entityId,
  organizationId,
}: {
  entityType: string;
  entityId: string;
  organizationId: string;
}): Promise<string | null> {
  if (entityType === 'risk') {
    const risk = await db.risk.findFirst({
      where: { id: entityId, organizationId },
      select: { title: true },
    });
    return risk?.title ?? null;
  }
  if (entityType === 'vendor') {
    const vendor = await db.vendor.findFirst({
      where: { id: entityId, organizationId },
      select: { name: true },
    });
    return vendor?.name ?? null;
  }
  return null;
}
