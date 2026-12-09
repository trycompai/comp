import { BadRequestException, NotFoundException } from '@nestjs/common';
import { db } from '@db';

export async function findOwnedControlIds({
  controlIds,
  organizationId,
}: {
  controlIds: string[];
  organizationId: string;
}): Promise<string[]> {
  const uniqueIds = [...new Set(controlIds)];
  const owned = await db.control.findMany({
    where: { id: { in: uniqueIds }, organizationId, archivedAt: null },
    select: { id: true },
  });
  if (owned.length !== uniqueIds.length) {
    throw new BadRequestException('One or more controls were not found');
  }
  return owned.map((c) => c.id);
}

// A link whose policy belongs to another organization can still be removed
// from the caller's own control side.
export async function unlinkForeignPolicyFromOwnControl({
  policyId,
  controlId,
  organizationId,
}: {
  policyId: string;
  controlId: string;
  organizationId: string;
}): Promise<void> {
  const control = await db.control.findFirst({
    where: { id: controlId, organizationId },
    select: { id: true },
  });
  if (!control) throw new NotFoundException('Policy or control not found');

  await db.control.update({
    where: { id: controlId, organizationId },
    data: { policies: { disconnect: { id: policyId } } },
  });
}
