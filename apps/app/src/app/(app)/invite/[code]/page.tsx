import { OnboardingLayout } from '@/components/onboarding/OnboardingLayout';
import { auth } from '@/utils/auth';
import { db } from '@db/server';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AcceptInvite } from '../../setup/components/accept-invite';
import { InviteNotMatchCard } from './components/InviteNotMatchCard';
import { InviteStatusCard } from './components/InviteStatusCard';
import { maskEmail } from './utils';

interface InvitePageProps {
  params: Promise<{ code: string }>;
}

export default async function InvitePage({ params }: InvitePageProps) {
  const { code } = await params;
  const session = await auth.api.getSession({
    headers: await headers(),
  });

  if (!session) {
    return redirect(`/auth?inviteCode=${code}`);
  }

  const invitation = await db.invitation.findFirst({
    where: {
      id: code,
    },
    include: {
      organization: {
        select: {
          id: true,
          name: true,
        },
      },
    },
  });

  if (!invitation) {
    return (
      <OnboardingLayout variant="setup" currentOrganization={null}>
        <div className="flex min-h-[calc(100dvh-80px)] w-full items-center justify-center p-4">
          <InviteStatusCard
            title="Invite not found"
            description="This invitation code does not exist. Please check the link or ask your admin to resend the invite."
            primaryHref="/"
            primaryLabel="Go home"
          />
        </div>
      </OnboardingLayout>
    );
  }

  // The accept action refuses a pending invitation past its expiry, so the
  // page shows it as expired instead of an Accept button that fails.
  const isAcceptable = invitation.status === 'pending' && invitation.expiresAt > new Date();

  if (!isAcceptable) {
    // Only an accepted invitation whose visitor is now an active member goes
    // straight into the org; removed or Inactive members get the refusal.
    const membership =
      invitation.status === 'accepted'
        ? await db.member.findFirst({
            where: {
              userId: session.user.id,
              organizationId: invitation.organizationId,
              deactivated: false,
              isActive: true,
            },
          })
        : null;

    if (membership) {
      // User is a member - redirect to the organization
      return redirect(`/${invitation.organizationId}`);
    }

    // User is not a member - show the appropriate message
    return (
      <OnboardingLayout variant="setup" currentOrganization={null}>
        <div className="flex min-h-[calc(100dvh-80px)] w-full items-center justify-center p-4">
          <InviteStatusCard
            title={
              invitation.status === 'accepted'
                ? 'Invite already accepted'
                : invitation.status === 'rejected'
                  ? 'Invite declined'
                  : 'Invite expired'
            }
            description={
              invitation.status === 'accepted'
                ? 'This invitation has already been accepted. If you believe this is a mistake, contact your organization admin.'
                : invitation.status === 'rejected'
                  ? 'You declined this invitation. To join, ask your organization admin to send a new invite.'
                  : 'This invitation has expired. Please ask your organization admin to send a new invite.'
            }
            primaryHref="/"
            primaryLabel="Go home"
          />
        </div>
      </OnboardingLayout>
    );
  }

  if (invitation.email !== session.user.email) {
    return (
      <OnboardingLayout variant="setup" currentOrganization={null}>
        <div className="flex min-h-[calc(100dvh-80px)] w-full items-center justify-center p-4">
          <InviteNotMatchCard
            currentEmail={session.user.email}
            invitedEmail={maskEmail(invitation.email)}
          />
        </div>
      </OnboardingLayout>
    );
  }

  return (
    <OnboardingLayout variant="setup" currentOrganization={null}>
      <div className="flex min-h-[calc(100dvh-80px)] w-full items-center justify-center p-4">
        <AcceptInvite
          inviteCode={invitation.id}
          organizationName={invitation.organization.name || ''}
        />
      </div>
    </OnboardingLayout>
  );
}
