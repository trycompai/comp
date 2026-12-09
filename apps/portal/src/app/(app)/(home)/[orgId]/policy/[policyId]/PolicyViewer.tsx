'use client';

import type { PortalPolicy } from '@/lib/portal-policy-types';
import type { JSONContent } from '@tiptap/react';
import { PolicyEditor } from '../../components/policy/PolicyEditor';
import { PortalPdfViewer } from '../../components/policy/PortalPdfViewer';

interface PolicyViewerProps {
  policy: PortalPolicy;
}

export default function PolicyViewer({ policy }: PolicyViewerProps) {
  const effectivePdfUrl = policy.pdfUrl;
  const effectiveContent = policy.content;

  if (policy.displayFormat === 'PDF' && effectivePdfUrl) {
    return (
      <PortalPdfViewer
        policyId={policy.id}
        organizationId={policy.organizationId}
        s3Key={effectivePdfUrl}
        versionId={policy.versionId ?? undefined}
      />
    );
  }

  const contentArray = (
    Array.isArray(effectiveContent) ? effectiveContent : [effectiveContent]
  ) as JSONContent[];

  return <PolicyEditor content={contentArray} />;
}
