import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import path from 'node:path';
import type { CheckResult } from '../../shared/types';
import { buildBoundedCheckResult, LINUX_MAX_IDLE_SECONDS } from './idle-evaluation';

export const DEFAULT_OMARCHY_PATH = '/usr/share/omarchy';
export const OMARCHY_MAX_IDLE_TIME_SECONDS = LINUX_MAX_IDLE_SECONDS;

export const OMARCHY_IPC_COMMAND = {
  IDLE_STATUS: ['idle', 'status'],
  IDLE_ENABLE: ['idle', 'enable'],
  LOCK_STATUS: ['lock', 'status'],
} as const;

export interface OmarchyIdleStatus {
  lock: number;
  stayAwake: boolean;
  stayAwakeStateLoaded: boolean;
  screensaver: number | null;
  appInhibited: boolean;
}

export interface OmarchyLockStatus {
  passwordPam: boolean;
  locked: boolean;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// /usr/share/omarchy/bin/omarchy-shell exits non-zero if OMARCHY_PATH is unset.
export function buildOmarchyIpcEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return {
    ...env,
    OMARCHY_PATH: env.OMARCHY_PATH?.trim() || DEFAULT_OMARCHY_PATH,
  };
}

export function resolveOmarchyShellBinary(env: NodeJS.ProcessEnv = process.env): string {
  const candidates = [
    env.OMARCHY_PATH?.trim() ? path.join(env.OMARCHY_PATH.trim(), 'bin', 'omarchy-shell') : null,
    path.join(DEFAULT_OMARCHY_PATH, 'bin', 'omarchy-shell'),
  ].filter((candidate): candidate is string => Boolean(candidate));

  return candidates.find(isExecutable) ?? 'omarchy-shell';
}

export function invokeOmarchyShell({
  args,
  env = process.env,
}: {
  args: readonly string[];
  env?: NodeJS.ProcessEnv;
}): string {
  return execFileSync(resolveOmarchyShellBinary(env), [...args], {
    encoding: 'utf-8',
    timeout: 5000,
    env: buildOmarchyIpcEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

export function isOmarchyInstalled(env: NodeJS.ProcessEnv = process.env): boolean {
  const omarchyPath = env.OMARCHY_PATH?.trim() || DEFAULT_OMARCHY_PATH;
  return existsSync(path.join(omarchyPath, 'shell', 'shell.qml'));
}

function invokeOmarchyShellJson({
  args,
  env,
}: {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}): Record<string, unknown> | null {
  try {
    const output = invokeOmarchyShell({ args, env });
    if (!output) return null;

    const parsed: unknown = JSON.parse(output);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function readOmarchyIdleStatus(
  env: NodeJS.ProcessEnv = process.env,
): OmarchyIdleStatus | null {
  const parsed = invokeOmarchyShellJson({ args: OMARCHY_IPC_COMMAND.IDLE_STATUS, env });
  if (!parsed) return null;

  if (typeof parsed.lock !== 'number' || !Number.isFinite(parsed.lock)) return null;

  if (typeof parsed.stayAwake !== 'boolean') return null;

  if (typeof parsed.stayAwakeStateLoaded !== 'boolean') return null;

  const screensaver =
    typeof parsed.screensaver === 'number' && Number.isFinite(parsed.screensaver)
      ? parsed.screensaver
      : null;
  const appInhibited = Array.isArray(parsed.appInhibitors) && parsed.appInhibitors.length > 0;

  return {
    lock: parsed.lock,
    stayAwake: parsed.stayAwake,
    stayAwakeStateLoaded: parsed.stayAwakeStateLoaded,
    screensaver,
    appInhibited,
  };
}

export function readOmarchyLockStatus(
  env: NodeJS.ProcessEnv = process.env,
): OmarchyLockStatus | null {
  const parsed = invokeOmarchyShellJson({ args: OMARCHY_IPC_COMMAND.LOCK_STATUS, env });
  if (!parsed || typeof parsed.passwordPam !== 'boolean') return null;

  return {
    passwordPam: parsed.passwordPam,
    locked: parsed.locked === true,
  };
}

// Checks stayAwake rather than enabled so transient media/call app inhibitors do not fail compliance.
export function checkOmarchyIdle(env: NodeJS.ProcessEnv = process.env): CheckResult | null {
  const status = readOmarchyIdleStatus(env);
  if (!status) return null;

  const lockStatus = readOmarchyLockStatus(env);
  const rawData = {
    lock: status.lock,
    stayAwake: status.stayAwake,
    stayAwakeStateLoaded: status.stayAwakeStateLoaded,
    screensaver: status.screensaver,
    appInhibited: status.appInhibited,
    lockServiceReachable: lockStatus !== null,
    passwordPam: lockStatus?.passwordPam ?? null,
  };

  const fail = (message: string): CheckResult =>
    buildBoundedCheckResult({
      passed: false,
      method: 'omarchy-shell (Omarchy)',
      rawData,
      message,
    });

  if (!lockStatus) {
    return fail(
      'Omarchy lock service is not running (ensure omarchy.lock is not in disabledPlugins in ~/.config/omarchy/shell.json)',
    );
  }

  if (!lockStatus.passwordPam) {
    return fail(
      'Omarchy lock service cannot lock because password PAM authentication is not configured',
    );
  }

  if (!status.stayAwakeStateLoaded) {
    return fail('Omarchy idle service has not finished loading stay-awake state');
  }

  if (status.stayAwake) {
    return fail('Screen lock is disabled because Omarchy Stay Awake is enabled');
  }

  if (status.lock <= 0) {
    return fail('Omarchy idle screen lock is disabled (idle.lock is 0)');
  }

  if (status.lock > OMARCHY_MAX_IDLE_TIME_SECONDS) {
    return fail(
      `Screen locks after ${status.lock} seconds (must be ${OMARCHY_MAX_IDLE_TIME_SECONDS} seconds or less)`,
    );
  }

  return buildBoundedCheckResult({
    passed: true,
    method: 'omarchy-shell (Omarchy)',
    rawData,
    message: `Screen locks after ${status.lock} seconds via Omarchy idle service`,
  });
}
