import type { Prisma } from '@db';

export type SharedAssessmentRow = {
  website: string;
  approved: boolean;
  tenantSubmitted: boolean;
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
 * Prisma filter for the shared rows another organization may read: catalogue
 * rows and reviewed rows. A row a tenant submitted stays hidden until approved.
 */
export const TRUSTED_SHARED_VENDOR_WHERE = {
  OR: [{ tenantSubmitted: false }, { approved: true }],
} satisfies Prisma.GlobalVendorsWhereInput;

type ProvenanceRow = {
  approved: boolean;
  tenantSubmitted: boolean;
  riskAssessmentData: unknown;
};

function isTrustedSharedRow(row: ProvenanceRow): boolean {
  return row.approved || !row.tenantSubmitted;
}

/**
 * The shared row a reader may use: a reviewed (approved) row first, then a
 * catalogue row. An unapproved tenant-submitted row is never used.
 */
export function pickSharedAssessmentRow<T extends ProvenanceRow>(
  rows: T[],
): T | null {
  const usable = rows.filter(
    (row) => row.riskAssessmentData !== null && isTrustedSharedRow(row),
  );
  return usable.find((row) => row.approved) ?? usable[0] ?? null;
}

/**
 * Public trust-portal links and badges use only a reviewed row, never data a
 * tenant could have written.
 */
export function pickApprovedAssessmentRow<T extends ProvenanceRow>(
  rows: T[],
): T | null {
  return (
    rows.find((row) => row.approved && row.riskAssessmentData !== null) ??
    null
  );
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
