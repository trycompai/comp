'use client';

import { completeInvitation } from '@/actions/organization/accept-invitation';
import { api } from '@/lib/api-client';
import { authClient } from '@/utils/auth-client';
import { Button } from '@trycompai/ui/button';
import { Icons } from '@trycompai/ui/icons';
import { Loader2 } from 'lucide-react';
import { useAction } from 'next-safe-action/hooks';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';

export function AcceptInvite({
  inviteCode,
  organizationName,
}: {
  inviteCode: string;
  organizationName: string;
}) {
  const { execute, isPending } = useAction(completeInvitation, {
    onSuccess: async (result) => {
      if (result.data?.data?.organizationId) {
        const orgId = result.data.data.organizationId;
        try {
          // Set the active organization before redirecting
          await authClient.organization.setActive({
            organizationId: orgId,
          });
        } catch (error) {
          console.error('Failed to set active organization:', error);
          // Continue with redirect even if setActive fails
        }
        // Use hard redirect to prevent React re-rendering the page
        // Server actions cause the parent Server Component to re-fetch data,
        // which would show "already accepted" before router.replace() executes
        window.location.href = `/${orgId}`;
      } else {
        // Fallback to home if no organizationId
        window.location.href = '/';
      }
    },
    onError: (error) => {
      console.error('Accept invitation error:', error);
      toast.error('Failed to accept invitation');
    },
  });

  const handleAccept = async () => {
    await execute({ inviteCode });
  };

  const [isDeclining, setIsDeclining] = useState(false);
  const handleDecline = async () => {
    setIsDeclining(true);
    const result = await api.post(`/v1/auth/invitations/${inviteCode}/decline`);
    if (result.error) {
      setIsDeclining(false);
      toast.error('Failed to decline invitation');
      return;
    }
    window.location.href = '/';
  };
  const isBusy = isPending || isDeclining;

  return (
    <div className="bg-card relative w-full max-w-[440px] rounded-sm border p-8 shadow-lg">
      <div className="mb-8 flex justify-center">
        <Link href="/">
          <Icons.Logo />
        </Link>
      </div>

      <div className="mb-8 space-y-1.5 text-center">
        <h1 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          You have been invited to join
        </h1>
        <p className="text-2xl font-semibold tracking-tight line-clamp-1">
          {organizationName || 'an organization'}
        </p>
        <p className="text-muted-foreground text-sm">
          Accept the invitation to join the organization, or decline it if you don&apos;t
          expect it.
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Button onClick={handleAccept} className="w-full" size="sm" disabled={isBusy}>
          {isPending ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Accepting...
            </>
          ) : (
            'Accept Invitation'
          )}
        </Button>
        <Button
          onClick={handleDecline}
          className="w-full"
          size="sm"
          variant="outline"
          disabled={isBusy}
        >
          {isDeclining ? (
            <>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" />
              Declining...
            </>
          ) : (
            'Decline'
          )}
        </Button>
      </div>
    </div>
  );
}
