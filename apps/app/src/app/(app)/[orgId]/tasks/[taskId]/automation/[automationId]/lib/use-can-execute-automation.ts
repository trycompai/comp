'use client';

import { usePermissions } from '@/hooks/use-permissions';

/**
 * Whether the member may run, publish or enable an automation. Mirrors
 * `requireAutomationExecutePermission`: the script gets `getSecret` over every
 * org secret, so both task:update and secret:read are needed. The server action
 * enforces it; this only hides controls that could only fail.
 */
export function useCanExecuteAutomation(): boolean {
  const { hasPermission } = usePermissions();
  return hasPermission('task', 'update') && hasPermission('secret', 'read');
}
