import { callerHasPermission } from '../attachments/caller-permission';
import type { AuthContext } from '../auth/types';
import type { BillingStatus } from './billing.types';

/**
 * Drops the parts of the billing status that other routes protect with a
 * stricter permission than `organization:read`: billing profile and invoices
 * (`organization:update`), background-check candidates (`member:read`) and
 * pentest runs (`pentest:read`). Allowance figures stay for every caller.
 */
export async function filterBillingStatusForCaller({
  status,
  authContext,
}: {
  status: BillingStatus;
  authContext: AuthContext;
}): Promise<BillingStatus> {
  const [canManageBilling, canReadMembers, canReadPentests] =
    await Promise.all([
      callerHasPermission({
        authContext,
        resource: 'organization',
        action: 'update',
      }),
      callerHasPermission({ authContext, resource: 'member', action: 'read' }),
      callerHasPermission({ authContext, resource: 'pentest', action: 'read' }),
    ]);

  return {
    ...status,
    preferences: canManageBilling ? status.preferences : null,
    invoices: canManageBilling ? status.invoices : [],
    usageRows: status.usageRows.filter((row) => {
      if (row.service === 'Background Check') return canReadMembers;
      return canReadPentests;
    }),
  };
}
