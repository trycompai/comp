import type { CheckResult } from '../../shared/types';
import { classifyLockCommand, extractSanitizedCommandName } from './lock-command';

export const LINUX_MAX_IDLE_SECONDS = 15 * 60;
// Mirrors CheckDetailsDto in apps/api/src/device-agent/dto/check-in.dto.ts.
const DTO_MAX_METHOD = 100;
const DTO_MAX_RAW = 2000;
const DTO_MAX_MESSAGE = 1000;

export interface IdleListener {
  timeout: number;
  onTimeout: string;
  conditional?: boolean;
}

export interface ParsedIdleConfig {
  lockCmd: string | null;
  listeners: IdleListener[];
  hasConditionalLock?: boolean;
}

export type IdleEvaluation =
  | { status: 'pass'; timeoutSeconds: number }
  | { status: 'timeout_too_long'; timeoutSeconds: number }
  | { status: 'missing_lock_cmd'; timeoutSeconds: number }
  | { status: 'unrecognized_lock_cmd'; timeoutSeconds: number; lockBin: string | null }
  | { status: 'conditional_only' }
  | { status: 'no_lock_listener' };

function truncate({ text, maxLength }: { text: string; maxLength: number }): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3)}...`;
}

function minTimeout({ current, candidate }: { current: number | null; candidate: number }): number {
  return current === null || candidate < current ? candidate : current;
}

export function buildBoundedCheckResult({
  passed,
  method,
  rawData,
  message,
}: {
  passed: boolean;
  method: string;
  rawData: Record<string, unknown>;
  message: string;
}): CheckResult {
  const sanitizedRaw: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(rawData)) {
    sanitizedRaw[key] =
      typeof value === 'string' ? truncate({ text: value, maxLength: 240 }) : value;
  }

  let raw = JSON.stringify(sanitizedRaw);
  if (raw.length > DTO_MAX_RAW) {
    raw = JSON.stringify({ truncated: true, passed });
  }

  return {
    checkType: 'screen_lock',
    passed,
    details: {
      method: truncate({ text: method, maxLength: DTO_MAX_METHOD }),
      raw,
      message: truncate({ text: message, maxLength: DTO_MAX_MESSAGE }),
    },
    checkedAt: new Date().toISOString(),
  };
}

export function evaluateIdleListeners({
  config,
  maxIdleSeconds = LINUX_MAX_IDLE_SECONDS,
  env = process.env,
  checkExecutable = false,
}: {
  config: ParsedIdleConfig;
  maxIdleSeconds?: number;
  env?: NodeJS.ProcessEnv;
  checkExecutable?: boolean;
}): IdleEvaluation {
  const lockCmdResult = config.lockCmd
    ? classifyLockCommand({ command: config.lockCmd, env, checkExecutable })
    : { kind: 'none' as const };

  let shortestValidTimeout: number | null = null;
  let shortestUnbackedLoginctlTimeout: number | null = null;
  let sawConditionalLock = Boolean(config.hasConditionalLock);

  for (const listener of config.listeners) {
    if (!Number.isSafeInteger(listener.timeout) || listener.timeout <= 0) continue;

    const classification = classifyLockCommand({
      command: listener.onTimeout,
      env,
      checkExecutable,
    });
    if (classification.kind === 'none') continue;

    if (listener.conditional) {
      sawConditionalLock = true;
      continue;
    }

    const locker = classification.kind === 'direct' ? classification : lockCmdResult;
    if (locker.kind !== 'direct') {
      shortestUnbackedLoginctlTimeout = minTimeout({
        current: shortestUnbackedLoginctlTimeout,
        candidate: listener.timeout,
      });
      continue;
    }

    shortestValidTimeout = minTimeout({
      current: shortestValidTimeout,
      candidate: listener.timeout + locker.graceSeconds,
    });
  }

  if (shortestValidTimeout !== null) {
    return shortestValidTimeout <= maxIdleSeconds
      ? { status: 'pass', timeoutSeconds: shortestValidTimeout }
      : { status: 'timeout_too_long', timeoutSeconds: shortestValidTimeout };
  }

  if (shortestUnbackedLoginctlTimeout !== null) {
    if (!config.lockCmd?.trim()) {
      return { status: 'missing_lock_cmd', timeoutSeconds: shortestUnbackedLoginctlTimeout };
    }
    return {
      status: 'unrecognized_lock_cmd',
      timeoutSeconds: shortestUnbackedLoginctlTimeout,
      lockBin: extractSanitizedCommandName(config.lockCmd),
    };
  }

  if (sawConditionalLock) {
    return { status: 'conditional_only' };
  }

  return { status: 'no_lock_listener' };
}

function formatEvaluationMessage({
  daemonName,
  evaluation,
  lockCmdKey,
}: {
  daemonName: string;
  evaluation: IdleEvaluation;
  lockCmdKey: string;
}): string {
  switch (evaluation.status) {
    case 'pass':
      return `Screen locks after ${evaluation.timeoutSeconds} seconds (${daemonName})`;
    case 'timeout_too_long':
      return `Screen locks after ${evaluation.timeoutSeconds} seconds via ${daemonName} (must be ${LINUX_MAX_IDLE_SECONDS} seconds or less)`;
    case 'missing_lock_cmd':
      return `${daemonName} triggers loginctl lock-session after ${evaluation.timeoutSeconds} seconds, but ${lockCmdKey} is not configured`;
    case 'unrecognized_lock_cmd':
      return evaluation.lockBin
        ? `${daemonName} ${lockCmdKey} invokes an unrecognized or unavailable command (${evaluation.lockBin}), so screen locking cannot be confirmed`
        : `${daemonName} ${lockCmdKey} uses an unrecognized or unavailable command, so screen locking cannot be confirmed`;
    case 'conditional_only':
      return `${daemonName} screen lock is only configured behind conditional rules and cannot be confirmed as always active`;
    case 'no_lock_listener':
      return `${daemonName} is running, but no valid screen lock timeout listener is configured`;
  }
}

export function formatIdleEvaluationResult({
  daemonName,
  method,
  evaluation,
  configPath,
  lockCmdKey,
}: {
  daemonName: string;
  method: string;
  evaluation: IdleEvaluation;
  configPath: string | null;
  lockCmdKey: string;
}): CheckResult {
  const rawData: Record<string, unknown> = {
    daemon: daemonName,
    configPath,
    status: evaluation.status,
    ...('timeoutSeconds' in evaluation ? { timeoutSeconds: evaluation.timeoutSeconds } : {}),
    ...(evaluation.status === 'unrecognized_lock_cmd' ? { lockBin: evaluation.lockBin } : {}),
  };

  return buildBoundedCheckResult({
    passed: evaluation.status === 'pass',
    method,
    rawData,
    message: formatEvaluationMessage({ daemonName, evaluation, lockCmdKey }),
  });
}
