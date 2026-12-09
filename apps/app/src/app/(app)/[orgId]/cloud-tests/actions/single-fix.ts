'use server';

import { auth as triggerAuth, tasks } from '@trigger.dev/sdk';
import { auth } from '@/utils/auth';
import { headers } from 'next/headers';

interface PreviewInput {
  connectionId: string;
  checkResultId: string;
  remediationKey: string;
  cachedPermissions?: string[];
}

export async function startPreview(
  input: PreviewInput,
): Promise<{ data?: { runId: string; accessToken: string }; error?: string }> {
  try {
    const session = await auth.api.getSession({
      headers: await headers(),
    });

    if (!session?.user?.id) {
      return { error: 'Unauthorized' };
    }

    const organizationId = session.session?.activeOrganizationId;
    if (!organizationId) {
      return { error: 'No active organization' };
    }

    const handle = await tasks.trigger(
      'remediate-preview',
      {
        connectionId: input.connectionId,
        organizationId,
        checkResultId: input.checkResultId,
        remediationKey: input.remediationKey,
        userId: session.user.id,
        cachedPermissions: input.cachedPermissions,
      },
      { tags: [organizationId] },
    );

    const accessToken = await triggerAuth.createPublicToken({
      scopes: { read: { runs: [handle.id] } },
    });

    return { data: { runId: handle.id, accessToken } };
  } catch (err) {
    console.error('Failed to start preview:', err);
    return { error: err instanceof Error ? err.message : 'Failed to load preview' };
  }
}

interface SingleFixInput {
  connectionId: string;
  checkResultId: string;
  remediationKey: string;
  acknowledgment?: string;
  /** The signed plan from the preview — only that exact plan runs. */
  approvalToken?: string;
}

export async function startSingleFix(
  input: SingleFixInput,
): Promise<{ data?: { runId: string; accessToken: string }; error?: string }> {
  try {
    const session = await auth.api.getSession({
      headers: await headers(),
    });

    if (!session?.user?.id) {
      return { error: 'Unauthorized' };
    }

    const organizationId = session.session?.activeOrganizationId;
    if (!organizationId) {
      return { error: 'No active organization' };
    }

    const handle = await tasks.trigger(
      'remediate-single',
      {
        connectionId: input.connectionId,
        organizationId,
        checkResultId: input.checkResultId,
        remediationKey: input.remediationKey,
        userId: session.user.id,
        acknowledgment: input.acknowledgment,
        approvalToken: input.approvalToken,
      },
      { tags: [organizationId] },
    );

    const accessToken = await triggerAuth.createPublicToken({
      scopes: { read: { runs: [handle.id] } },
    });

    return { data: { runId: handle.id, accessToken } };
  } catch (err) {
    console.error('Failed to start single fix:', err);
    return { error: err instanceof Error ? err.message : 'Failed to start fix' };
  }
}
