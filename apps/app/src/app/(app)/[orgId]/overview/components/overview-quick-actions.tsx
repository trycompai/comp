'use client';

import { PolicyAcknowledgmentInvalidationDialog } from '@/components/policies/PolicyAcknowledgmentInvalidationDialog';
import { URL_ORGANIZATION_HEADER } from '@/lib/url-organization';
import { useParams, useRouter } from 'next/navigation';
import { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

export interface PendingOffboardingMember {
  memberId: string;
  name: string;
  email: string;
  offboardDate: string;
  completedItems: number;
  totalItems: number;
}

export interface PendingOffboardingResponse {
  members: PendingOffboardingMember[];
}

/** Overview policy summary: the API sends an acknowledgment count, never member ids. */
export interface PublishablePolicy {
  id: string;
  signedByCount?: number;
}

export function getAcknowledgmentCountTotal(policies: readonly PublishablePolicy[]) {
  return policies.reduce((total, policy) => total + (policy.signedByCount ?? 0), 0);
}

export function formatQuickActionStatus(status: string) {
  return status.replace('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function getQuickActionProgressWidth({
  totalPolicies,
  totalTasks,
  unpublishedPolicies,
  incompleteTasks,
}: {
  totalPolicies: number;
  totalTasks: number;
  unpublishedPolicies: number;
  incompleteTasks: number;
}) {
  if (totalPolicies + totalTasks === 0) {
    return 0;
  }

  return (
    ((totalPolicies + totalTasks - (unpublishedPolicies + incompleteTasks)) /
      (totalPolicies + totalTasks)) *
    100
  );
}

export function usePublishAllPoliciesAction({
  unpublishedPolicies,
}: {
  unpublishedPolicies: PublishablePolicy[];
}) {
  const router = useRouter();
  const { orgId } = useParams<{ orgId: string }>();
  const [isConfirmDialogOpen, setIsConfirmDialogOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const isPublishingRef = useRef(false);
  const bulkAcknowledgmentInvalidations = useMemo(
    () => getAcknowledgmentCountTotal(unpublishedPolicies),
    [unpublishedPolicies],
  );

  const handlePublishAllPolicies = async () => {
    if (isPublishingRef.current) {
      return;
    }

    isPublishingRef.current = true;
    setIsLoading(true);
    try {
      const response = await fetch('/api/policies/publish-all', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Publish in the organization this page shows, not the session's
          // active one (another tab can switch it). The API checks membership.
          ...(orgId ? { [URL_ORGANIZATION_HEADER]: orgId } : {}),
        },
        credentials: 'include',
      });

      if (!response.ok) {
        throw new Error('Failed to publish policies');
      }

      toast.success('All policies published!');
      setIsConfirmDialogOpen(false);
      router.refresh();
    } catch {
      toast.error('Failed to publish policies.');
    } finally {
      isPublishingRef.current = false;
      setIsLoading(false);
    }
  };

  const handlePublishAllClick = () => {
    if (isPublishingRef.current) {
      return;
    }

    if (bulkAcknowledgmentInvalidations === 0) {
      void handlePublishAllPolicies();
      return;
    }

    setIsConfirmDialogOpen(true);
  };

  const publishAllPoliciesDialog = (
    <PolicyAcknowledgmentInvalidationDialog
      acknowledgmentCount={bulkAcknowledgmentInvalidations}
      actionDescription="Publishing these policies"
      confirmText="Publish and invalidate"
      isLoading={isLoading}
      onConfirm={() => void handlePublishAllPolicies()}
      onOpenChange={setIsConfirmDialogOpen}
      open={isConfirmDialogOpen}
    />
  );

  return {
    handlePublishAllClick,
    isPublishing: isLoading,
    publishAllPoliciesDialog,
  };
}
