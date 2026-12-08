import { requireRoutePermission } from '@/lib/permissions.server';
import { db } from '@db/server';
import type { Metadata } from 'next';
import { PortalSettings } from './portal-settings';

export default async function PortalSettingsPage({
  params,
}: {
  params: Promise<{ orgId: string }>;
}) {
  const { orgId } = await params;
  // Checked here, not only in the layouts: an RSC request can skip layouts.
  await requireRoutePermission('settings', orgId);

  const organization = await db.organization.findUnique({
    where: { id: orgId },
    select: {
      deviceAgentStepEnabled: true,
      securityTrainingStepEnabled: true,
      whistleblowerReportEnabled: true,
      accessRequestFormEnabled: true,
    },
  });

  return (
    <PortalSettings
      deviceAgentStepEnabled={organization?.deviceAgentStepEnabled ?? true}
      securityTrainingStepEnabled={organization?.securityTrainingStepEnabled ?? true}
      whistleblowerReportEnabled={organization?.whistleblowerReportEnabled ?? true}
      accessRequestFormEnabled={organization?.accessRequestFormEnabled ?? true}
    />
  );
}

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: 'Portal Settings',
  };
}
