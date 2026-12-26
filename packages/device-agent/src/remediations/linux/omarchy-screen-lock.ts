import {
  invokeOmarchyShell,
  OMARCHY_IPC_COMMAND,
  OMARCHY_MAX_IDLE_TIME_SECONDS,
  readOmarchyIdleStatus,
  readOmarchyLockStatus,
  type OmarchyIdleStatus,
} from '../../checks/linux/omarchy-idle';
import type { RemediationResult } from '../../shared/types';
import { updateOmarchyShellLockTimeout } from './omarchy-shell-config';

function fail(message: string): RemediationResult {
  return { checkType: 'screen_lock', success: false, message };
}

function disableStayAwake(env: NodeJS.ProcessEnv): void {
  invokeOmarchyShell({ args: OMARCHY_IPC_COMMAND.IDLE_ENABLE, env });
}

export function remediateOmarchyIdle({
  env = process.env,
  initialIdleStatus,
}: {
  env?: NodeJS.ProcessEnv;
  initialIdleStatus?: OmarchyIdleStatus | null;
} = {}): RemediationResult {
  const status = initialIdleStatus !== undefined ? initialIdleStatus : readOmarchyIdleStatus(env);
  if (!status) {
    return fail(
      'Omarchy idle service is not running. Start Omarchy shell or configure idle.lock in ~/.config/omarchy/shell.json.',
    );
  }

  const lockStatus = readOmarchyLockStatus(env);
  if (!lockStatus) {
    return fail(
      'Omarchy lock service is not running. Ensure omarchy.lock is not in disabledPlugins in ~/.config/omarchy/shell.json.',
    );
  }

  if (!lockStatus.passwordPam) {
    return fail(
      'Cannot auto-fix: Omarchy lock service reports password PAM authentication is not configured.',
    );
  }

  if (!status.stayAwakeStateLoaded) {
    return fail('Omarchy idle service is still initializing stay-awake state. Try again shortly.');
  }

  const needsTimeoutFix = status.lock <= 0 || status.lock > OMARCHY_MAX_IDLE_TIME_SECONDS;
  const actions: string[] = [];

  if (needsTimeoutFix) {
    const updateResult = updateOmarchyShellLockTimeout(env);
    if ('error' in updateResult) return fail(updateResult.error);

    if (updateResult.updated) {
      actions.push(`set idle.lock to ${OMARCHY_MAX_IDLE_TIME_SECONDS} seconds`);
    }
  }

  if (status.stayAwake) {
    try {
      disableStayAwake(env);
      actions.push('disabled Stay Awake');
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const partialNote = actions.length > 0 ? `Completed (${actions.join(', ')}), but ` : '';
      return fail(`${partialNote}failed to disable Omarchy Stay Awake: ${detail}`);
    }
  }

  const verified = readOmarchyIdleStatus(env);
  if (verified?.stayAwake) {
    return fail(
      'Stay Awake is still active after remediation. Run: omarchy toggle idle allow-idle',
    );
  }

  if (actions.length === 0) {
    return {
      checkType: 'screen_lock',
      success: true,
      message: `Omarchy screen lock is already compliant (${status.lock} seconds)`,
    };
  }

  return {
    checkType: 'screen_lock',
    success: true,
    message: `Omarchy screen lock configured: ${actions.join(' and ')}`,
  };
}
