import type { Prisma } from '@db';

export type SharedAssessmentRow = {
  website: string;
  approved: boolean;
  riskAssessmentData: Prisma.JsonValue | null;
  riskAssessmentVersion: string | null;
  riskAssessmentUpdatedAt: Date | null;
};

export type VendorAssessmentSource = {
  name: string;
  website: string | null;
  riskAssessmentData: Prisma.JsonValue | null;
  riskAssessmentVersion: string | null;
  riskAssessmentUpdatedAt: Date | null;
};

export type ResolvedAssessment = {
  riskAssessmentData: Prisma.JsonValue | null;
  riskAssessmentVersion: string | null;
  riskAssessmentUpdatedAt: Date | null;
};

/**
 * The shared row a reader may use: a reviewed (approved) row first. Tenant
 * research no longer writes shared rows, so an unapproved row only holds
 * catalogue or pre-existing data.
 */
export function pickSharedAssessmentRow<
  T extends { approved: boolean; riskAssessmentData: unknown },
>(rows: T[]): T | null {
  const withData = rows.filter((row) => row.riskAssessmentData !== null);
  return withData.find((row) => row.approved) ?? withData[0] ?? null;
}

/** Catalogue search shows an assessment only from a reviewed row. */
export function withoutUnreviewedAssessment<
  T extends { approved: boolean; riskAssessmentData: Prisma.JsonValue | null },
>(row: T): T {
  return row.approved ? row : { ...row, riskAssessmentData: null };
}

/** Replaces the identity fields of shared data with the reading vendor's own. */
export function withVendorIdentity({
  data,
  vendorName,
  vendorWebsite,
}: {
  data: Prisma.JsonValue | null;
  vendorName: string;
  vendorWebsite: string | null;
}): Prisma.JsonValue | null {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
  return { ...data, vendorName, vendorWebsite };
}

/** The organization's own research first, else a shared row stripped of another tenant's identity. */
export function resolveVendorAssessment({
  vendor,
  sharedRows,
}: {
  vendor: VendorAssessmentSource;
  sharedRows: SharedAssessmentRow[];
}): ResolvedAssessment {
  if (vendor.riskAssessmentData !== null) {
    return {
      riskAssessmentData: vendor.riskAssessmentData,
      riskAssessmentVersion: vendor.riskAssessmentVersion,
      riskAssessmentUpdatedAt: vendor.riskAssessmentUpdatedAt,
    };
  }
  const shared = pickSharedAssessmentRow(sharedRows);
  if (!shared) {
    return {
      riskAssessmentData: null,
      riskAssessmentVersion: null,
      riskAssessmentUpdatedAt: null,
    };
  }
  return {
    riskAssessmentData: withVendorIdentity({
      data: shared.riskAssessmentData,
      vendorName: vendor.name,
      vendorWebsite: vendor.website,
    }),
    riskAssessmentVersion: shared.riskAssessmentVersion,
    riskAssessmentUpdatedAt: shared.riskAssessmentUpdatedAt,
  };
}
