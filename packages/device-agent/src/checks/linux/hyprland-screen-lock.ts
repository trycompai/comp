import type { CheckResult } from '../../shared/types';
import { loadHypridleConfig, resolveHypridleConfigPath } from './hypridle-paths';
import {
  buildBoundedCheckResult,
  evaluateIdleListeners,
  formatIdleEvaluationResult,
  LINUX_MAX_IDLE_SECONDS,
  type ParsedIdleConfig,
} from './idle-evaluation';
import { checkOmarchyIdle, isOmarchyInstalled } from './omarchy-idle';
import { errnoCode, findSessionProcesses, type SessionProcess } from './proc-utils';
import { resolveSwayidleConfig } from './swayidle-config';

const CONFIG_MTIME_TOLERANCE_MS = 1000;

const HYPRLAND_PROCESS = {
  COMPOSITOR: 'Hyprland',
  HYPRIDLE: 'hypridle',
  SWAYIDLE: 'swayidle',
} as const;

type IdleConfigResolution =
  | {
      ok: true;
      config: ParsedIdleConfig;
      configPath: string | null;
      mtimeMs: number | null;
    }
  | { ok: false; result: CheckResult };

interface IdleDaemonDescriptor {
  daemonName: string;
  method: string;
  lockCmdKey: string;
  staleMessage: string;
  resolveConfig: (args: { proc: SessionProcess; env: NodeJS.ProcessEnv }) => IdleConfigResolution;
}

function hasHyprlandToken(value: string): boolean {
  return value
    .split(':')
    .map((token) => token.trim().toLowerCase())
    .includes('hyprland');
}

export function isHyprlandSession(env: NodeJS.ProcessEnv = process.env): boolean {
  const desktopVars = [env.XDG_CURRENT_DESKTOP, env.XDG_SESSION_DESKTOP, env.DESKTOP_SESSION]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));

  if (desktopVars.some(hasHyprlandToken) || Boolean(env.HYPRLAND_INSTANCE_SIGNATURE?.trim())) {
    return true;
  }

  if (desktopVars.length > 0) {
    return false;
  }

  // Hyprland creates WAYLAND_DISPLAY for child clients, so its own /proc/environ lacks it.
  const hyprlandProcs = findSessionProcesses({
    commNames: [HYPRLAND_PROCESS.COMPOSITOR],
    sessionEnv: env,
    requireWaylandDisplay: false,
  }).get(HYPRLAND_PROCESS.COMPOSITOR);
  return Boolean(hyprlandProcs && hyprlandProcs.length > 0);
}

const HYPRIDLE_DAEMON: IdleDaemonDescriptor = {
  daemonName: HYPRLAND_PROCESS.HYPRIDLE,
  method: 'hypridle (Hyprland)',
  lockCmdKey: 'general.lock_cmd',
  staleMessage:
    'hypridle.conf was modified after hypridle started; restart hypridle to apply changes',
  resolveConfig({ proc, env }) {
    const resolved = resolveHypridleConfigPath({ cmdline: proc.cmdline, env, cwd: proc.cwd });
    if (!resolved.configPath) {
      return {
        ok: false,
        result: buildBoundedCheckResult({
          passed: false,
          method: 'hypridle (Hyprland)',
          rawData: { daemon: HYPRLAND_PROCESS.HYPRIDLE, configPath: null },
          message: 'hypridle is running, but no hypridle.conf configuration file was found',
        }),
      };
    }

    try {
      const loaded = loadHypridleConfig({ configPath: resolved.configPath, env });
      return {
        ok: true,
        config: loaded.config,
        configPath: resolved.configPath,
        mtimeMs: loaded.latestMtimeMs,
      };
    } catch (error) {
      const code = errnoCode(error) ?? 'EIO';
      return {
        ok: false,
        result: buildBoundedCheckResult({
          passed: false,
          method: 'hypridle (Hyprland)',
          rawData: {
            daemon: HYPRLAND_PROCESS.HYPRIDLE,
            configPath: resolved.configPath,
            error: code,
          },
          message: `hypridle is running, but its configuration file could not be read (${code})`,
        }),
      };
    }
  },
};

const SWAYIDLE_DAEMON: IdleDaemonDescriptor = {
  daemonName: HYPRLAND_PROCESS.SWAYIDLE,
  method: 'swayidle (Hyprland)',
  lockCmdKey: 'lock',
  staleMessage:
    'swayidle config was modified after swayidle started; restart swayidle to apply changes',
  resolveConfig({ proc, env }) {
    const resolved = resolveSwayidleConfig({ cmdline: proc.cmdline, env, cwd: proc.cwd });
    if (resolved.explicitConfigError) {
      return {
        ok: false,
        result: buildBoundedCheckResult({
          passed: false,
          method: 'swayidle (Hyprland)',
          rawData: {
            daemon: HYPRLAND_PROCESS.SWAYIDLE,
            configPath: resolved.configPath,
            error: resolved.explicitConfigError,
          },
          message: `swayidle is running, but its configuration file could not be read (${resolved.explicitConfigError})`,
        }),
      };
    }

    return {
      ok: true,
      config: resolved.parsed,
      configPath: resolved.configPath,
      mtimeMs: resolved.configMtimeMs,
    };
  },
};

function checkIdleProcesses({
  processes,
  env,
  daemon,
}: {
  processes: SessionProcess[];
  env: NodeJS.ProcessEnv;
  daemon: IdleDaemonDescriptor;
}): CheckResult | null {
  if (processes.length === 0) return null;

  let firstFailure: CheckResult | null = null;

  for (const proc of processes) {
    const effectiveEnv: NodeJS.ProcessEnv = { ...env, ...proc.env };
    const resolution = daemon.resolveConfig({ proc, env: effectiveEnv });

    if (!resolution.ok) {
      firstFailure ??= resolution.result;
      continue;
    }

    if (
      resolution.mtimeMs !== null &&
      resolution.mtimeMs > proc.startedAtMs + CONFIG_MTIME_TOLERANCE_MS
    ) {
      firstFailure ??= buildBoundedCheckResult({
        passed: false,
        method: daemon.method,
        rawData: {
          daemon: daemon.daemonName,
          configPath: resolution.configPath,
          status: 'config_newer',
        },
        message: daemon.staleMessage,
      });
      continue;
    }

    const evaluation = evaluateIdleListeners({
      config: resolution.config,
      maxIdleSeconds: LINUX_MAX_IDLE_SECONDS,
      env: effectiveEnv,
      checkExecutable: true,
    });

    const result = formatIdleEvaluationResult({
      daemonName: daemon.daemonName,
      method: daemon.method,
      evaluation,
      configPath: resolution.configPath,
      lockCmdKey: daemon.lockCmdKey,
    });

    if (result.passed) return result;

    firstFailure ??= result;
  }

  return firstFailure;
}

export function checkHyprlandScreenLock(env: NodeJS.ProcessEnv = process.env): CheckResult {
  const omarchyResult = checkOmarchyIdle(env);
  if (omarchyResult !== null) {
    return omarchyResult;
  }

  const procMap = findSessionProcesses({
    commNames: [HYPRLAND_PROCESS.HYPRIDLE, HYPRLAND_PROCESS.SWAYIDLE],
    sessionEnv: env,
  });

  const hypridleResult = checkIdleProcesses({
    processes: procMap.get(HYPRLAND_PROCESS.HYPRIDLE) ?? [],
    env,
    daemon: HYPRIDLE_DAEMON,
  });
  if (hypridleResult?.passed) return hypridleResult;

  const swayidleResult = checkIdleProcesses({
    processes: procMap.get(HYPRLAND_PROCESS.SWAYIDLE) ?? [],
    env,
    daemon: SWAYIDLE_DAEMON,
  });
  if (swayidleResult?.passed) return swayidleResult;

  if (hypridleResult !== null) return hypridleResult;

  if (swayidleResult !== null) return swayidleResult;

  const omarchyInstalled = isOmarchyInstalled(env);
  const message = omarchyInstalled
    ? 'No active idle lock daemon detected. Ensure omarchy-shell (with omarchy.idle and omarchy.lock enabled) or hypridle is running.'
    : 'No active Hyprland idle daemon detected. Run hypridle or swayidle with a screen lock timeout of 15 minutes or less.';

  return buildBoundedCheckResult({
    passed: false,
    method: 'omarchy-shell + hypridle + swayidle (Hyprland)',
    rawData: {
      desktop: env.XDG_CURRENT_DESKTOP ?? 'Hyprland',
      omarchyInstalled,
      activeDaemon: null,
    },
    message,
  });
}
