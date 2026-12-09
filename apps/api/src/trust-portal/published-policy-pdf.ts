type PolicyPdfSource<TContent> = {
  content: TContent;
  pdfUrl: string | null;
  currentVersion: { content: TContent; pdfUrl: string | null } | null;
};

/**
 * Policy.pdfUrl can hold a draft upload, so a policy with a published version
 * is served only from that version: its own PDF, else its content render.
 */
export function publishedPolicyPdfSource<TContent>(
  policy: PolicyPdfSource<TContent>,
): { content: TContent; pdfUrl: string | null } {
  if (policy.currentVersion) {
    return {
      content: policy.currentVersion.content,
      pdfUrl: policy.currentVersion.pdfUrl,
    };
  }
  return { content: policy.content, pdfUrl: policy.pdfUrl };
}
