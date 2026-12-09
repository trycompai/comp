import type { Prisma } from '@db';

/** A published version owns its PDF; the policy-level PDF may be an unpublished upload. */
export function publishedPdfUrl(policy: {
  pdfUrl: string | null;
  currentVersion: { pdfUrl: string | null } | null;
}): string | null {
  return policy.currentVersion ? policy.currentVersion.pdfUrl : policy.pdfUrl;
}

/** Policy-level fields can hold a working draft; portal readers get the published version. */
export function publishedPolicyFields({
  policy,
  excludeContent = false,
}: {
  policy: {
    content?: Prisma.JsonValue[];
    pdfUrl: string | null;
    currentVersion: {
      content: Prisma.JsonValue[];
      pdfUrl: string | null;
    } | null;
  };
  excludeContent?: boolean;
}) {
  return {
    ...(excludeContent
      ? {}
      : {
          content: policy.currentVersion?.content ?? policy.content ?? [],
          draftContent: [],
        }),
    pdfUrl: publishedPdfUrl(policy),
    pendingVersionId: null,
  };
}
