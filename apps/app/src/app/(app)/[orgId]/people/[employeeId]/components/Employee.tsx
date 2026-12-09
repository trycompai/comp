'use client';

import type { TrainingVideo } from '@/lib/data/training-videos';
import type { EmployeeTrainingVideoCompletion, Member, Organization, User } from '@db';
import {
  PageLayout,
  Stack,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@trycompai/design-system';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useState } from 'react';
import type { DeviceWithChecks, FleetPolicy, Host } from '../../devices/types';
import type { BackgroundCheckBillingStatus, BackgroundCheckRecord } from './backgroundCheckTypes';
import { EmployeeBackgroundCheck } from './EmployeeBackgroundCheck';
import { EmployeeDetails, type EmployeeNameChange } from './EmployeeDetails';
import { EmployeeDevice } from './EmployeeDevice';
import { EmployeePageHeader } from './EmployeePageHeader';
import { EmployeeAccess } from './EmployeeAccess';
import { EmployeePolicies, type EmployeePolicyStatus } from './EmployeePolicies';
import { EmployeeHipaaTraining, EmployeeTrainingVideos } from './EmployeeTraining';
import { isAuditorOnly } from './isAuditorOnly';
import { OffboardingChecklist } from './OffboardingChecklist';

type EmployeeTab =
  | 'details'
  | 'policies'
  | 'training'
  | 'hipaa'
  | 'device'
  | 'access'
  | 'offboarding'
  | 'background-check';

interface EmployeeProps {
  employee: Member & {
    user: User;
  };
  /** Null when the viewer lacks policy:read; the policies tab is hidden. */
  policies: EmployeePolicyStatus[] | null;
  trainingVideos: (EmployeeTrainingVideoCompletion & {
    metadata: TrainingVideo;
  })[];
  fleetPolicies: FleetPolicy[];
  host: Host;
  canEdit: boolean;
  nameChange?: EmployeeNameChange;
  organization: Pick<Organization, 'id' | 'securityTrainingStepEnabled' | 'deviceAgentStepEnabled'>;
  memberDevice: DeviceWithChecks | null;
  orgId: string;
  hasHipaaFramework: boolean;
  hipaaCompletedAt: Date | null;
  initialBackgroundCheck: BackgroundCheckRecord | null;
  initialBackgroundCheckBillingStatus: BackgroundCheckBillingStatus;
  backgroundCheckStepEnabled: boolean;
  memberBackgroundCheckExempt: boolean;
}

export function Employee({
  employee,
  policies,
  trainingVideos,
  fleetPolicies,
  host,
  canEdit,
  nameChange,
  organization,
  memberDevice,
  orgId,
  hasHipaaFramework,
  hipaaCompletedAt,
  initialBackgroundCheck,
  initialBackgroundCheckBillingStatus,
  backgroundCheckStepEnabled,
  memberBackgroundCheckExempt,
}: EmployeeProps) {
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const router = useRouter();

  // CS-416: auditor-only members aren't subject to background checks, so the
  // tab, header status, and content are hidden for them.
  const showBackgroundCheck = backgroundCheckStepEnabled && !isAuditorOnly(employee.role);

  const availableTabs: EmployeeTab[] = [
    'details',
    ...(policies ? (['policies'] as EmployeeTab[]) : []),
    'training',
    ...(hasHipaaFramework ? (['hipaa'] as EmployeeTab[]) : []),
    'device',
    'access',
    ...(showBackgroundCheck ? (['background-check'] as EmployeeTab[]) : []),
    ...(employee.offboardDate ? (['offboarding'] as EmployeeTab[]) : []),
  ];

  const resolveTab = (): EmployeeTab => {
    if (
      showBackgroundCheck &&
      (searchParams.get('background_check_step') || searchParams.get('background_check_billing'))
    ) {
      return 'background-check';
    }
    const tabParam = searchParams.get('tab');
    if (tabParam && availableTabs.includes(tabParam as EmployeeTab)) {
      return tabParam as EmployeeTab;
    }
    return 'details';
  };

  const activeTab = resolveTab();

  const handleTabChange = useCallback(
    (value: string) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value === 'details') {
        params.delete('tab');
      } else {
        params.set('tab', value);
      }
      params.delete('background_check_step');
      params.delete('background_check_billing');
      const query = params.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  const [memberExempt, setMemberExempt] = useState(memberBackgroundCheckExempt);
  const [lastSyncedExempt, setLastSyncedExempt] = useState(memberBackgroundCheckExempt);

  if (memberBackgroundCheckExempt !== lastSyncedExempt) {
    setLastSyncedExempt(memberBackgroundCheckExempt);
    setMemberExempt(memberBackgroundCheckExempt);
  }

  return (
    <PageLayout
      header={
        <EmployeePageHeader
          employeeName={employee.user.name ?? 'Employee'}
          orgId={orgId}
          backgroundCheck={initialBackgroundCheck}
          backgroundCheckStepEnabled={showBackgroundCheck}
          memberBackgroundCheckExempt={memberExempt}
        />
      }
    >
      <Tabs
        value={activeTab}
        onValueChange={(value) => {
          if (value) handleTabChange(value);
        }}
      >
        <Stack gap="4">
          <TabsList variant="underline">
            <TabsTrigger value="details">Details</TabsTrigger>
            {policies && <TabsTrigger value="policies">Policies</TabsTrigger>}
            <TabsTrigger value="training">Training Videos</TabsTrigger>
            {hasHipaaFramework && <TabsTrigger value="hipaa">HIPAA Training</TabsTrigger>}
            <TabsTrigger value="device">Device</TabsTrigger>
            <TabsTrigger value="access">Access</TabsTrigger>
            {showBackgroundCheck && (
              <TabsTrigger value="background-check">Background Check</TabsTrigger>
            )}
            {employee.offboardDate && <TabsTrigger value="offboarding">Offboarding</TabsTrigger>}
          </TabsList>
          <TabsContent value="details">
            <EmployeeDetails employee={employee} canEdit={canEdit} nameChange={nameChange} />
          </TabsContent>
          {policies && (
            <TabsContent value="policies">
              <EmployeePolicies policies={policies} />
            </TabsContent>
          )}
          <TabsContent value="training">
            <EmployeeTrainingVideos
              employee={employee}
              trainingVideos={trainingVideos}
              organization={organization}
            />
          </TabsContent>
          {hasHipaaFramework && (
            <TabsContent value="hipaa">
              <EmployeeHipaaTraining
                employee={employee}
                organization={organization}
                hipaaCompletedAt={hipaaCompletedAt}
              />
            </TabsContent>
          )}
          <TabsContent value="access">
            <EmployeeAccess memberId={employee.id} organizationId={orgId} />
          </TabsContent>
          <TabsContent value="device">
            <EmployeeDevice
              organization={organization}
              memberDevice={memberDevice}
              host={host}
              fleetPolicies={fleetPolicies}
            />
          </TabsContent>
          {employee.offboardDate && (
            <TabsContent value="offboarding">
              <OffboardingChecklist
                memberId={employee.id}
                canEdit={canEdit}
                offboardDate={employee.offboardDate?.toISOString() ?? ''}
              />
            </TabsContent>
          )}
          {showBackgroundCheck && (
            <TabsContent value="background-check">
              <EmployeeBackgroundCheck
                employee={employee}
                organizationId={orgId}
                initialBackgroundCheck={initialBackgroundCheck}
                initialBillingStatus={initialBackgroundCheckBillingStatus}
                backgroundCheckStepEnabled={backgroundCheckStepEnabled}
                memberBackgroundCheckExempt={memberExempt}
                onMemberBackgroundCheckExemptChange={setMemberExempt}
              />
            </TabsContent>
          )}
        </Stack>
      </Tabs>
    </PageLayout>
  );
}
