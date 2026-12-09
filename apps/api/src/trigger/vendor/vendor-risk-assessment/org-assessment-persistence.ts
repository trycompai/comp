import { db } from '@db';
import type { Prisma } from '@db';
import type {
  VendorRiskAssessmentDataV1,
  VendorRiskAssessmentNewsItem,
} from './agent-types';
import { mergeNewsIntoRiskAssessment } from './description';

function nextVersion(current: string | null): string {
  if (!current || !current.startsWith('v')) return 'v1';
  const n = parseInt(current.slice(1), 10);
  return Number.isNaN(n) ? 'v1' : `v${n + 1}`;
}

/**
 * Stores a research result on the organization's own vendor. Research is
 * steered by customer input, so it never writes the shared GlobalVendors rows
 * other organizations read.
 */
export async function persistOrgVendorAssessment({
  vendorId,
  organizationId,
  data,
}: {
  vendorId: string;
  organizationId: string;
  data: Prisma.InputJsonValue;
}): Promise<string> {
  const current = await db.vendor.findFirst({
    where: { id: vendorId, organizationId },
    select: { riskAssessmentVersion: true },
  });
  const version = nextVersion(current?.riskAssessmentVersion ?? null);
  await db.vendor.updateMany({
    where: { id: vendorId, organizationId },
    data: {
      riskAssessmentData: data,
      riskAssessmentVersion: version,
      riskAssessmentUpdatedAt: new Date(),
    },
  });
  return version;
}

export async function mergeNewsIntoOrgVendorAssessment({
  vendorId,
  organizationId,
  news,
}: {
  vendorId: string;
  organizationId: string;
  news: VendorRiskAssessmentNewsItem[];
}): Promise<void> {
  const current = await db.vendor.findFirst({
    where: { id: vendorId, organizationId },
    select: { riskAssessmentData: true },
  });
  const existing = current?.riskAssessmentData;
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
    return;
  }
  const merged = mergeNewsIntoRiskAssessment(
    existing as unknown as VendorRiskAssessmentDataV1,
    news,
  );
  await db.vendor.updateMany({
    where: { id: vendorId, organizationId },
    data: { riskAssessmentData: JSON.parse(JSON.stringify(merged)) },
  });
}
