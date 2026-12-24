import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import type { IdleListener, ParsedIdleConfig } from './idle-evaluation';
import { errnoCode, expandHomePath, readBoundedRegularFile } from './proc-utils';
import { tokenizeShellWords } from './shell-tokens';

const SWAYIDLE_EVENT = {
  TIMEOUT: 'timeout',
  RESUME: 'resume',
  LOCK: 'lock',
  UNLOCK: 'unlock',
  BEFORE_SLEEP: 'before-sleep',
  AFTER_RESUME: 'after-resume',
  IDLEHINT: 'idlehint',
} as const;

const SWAYIDLE_SINGLE_ARG_EVENTS: ReadonlySet<string> = new Set([
  SWAYIDLE_EVENT.UNLOCK,
  SWAYIDLE_EVENT.BEFORE_SLEEP,
  SWAYIDLE_EVENT.AFTER_RESUME,
  SWAYIDLE_EVENT.IDLEHINT,
]);
const DECIMAL_INTEGER = /^\d+$/;

export interface SwayidleResolutionResult {
  parsed: ParsedIdleConfig;
  configPath: string | null;
  configMtimeMs: number | null;
  explicitConfigError?: string;
}

type SwayidleFileLoad =
  | { ok: true; parsed: ParsedIdleConfig; configPath: string | null; configMtimeMs: number | null }
  | { ok: false; configPath: string; error: string };

function parseDecimalTimeout(raw: string): number | null {
  if (!DECIMAL_INTEGER.test(raw)) return null;

  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

function parseSwayidleCliEvents(tokens: string[]): ParsedIdleConfig {
  const listeners: IdleListener[] = [];
  let lockCmd: string | null = null;
  let i = 0;

  while (i < tokens.length) {
    const keyword = tokens[i];

    if (keyword === SWAYIDLE_EVENT.TIMEOUT) {
      const timeoutStr = tokens[i + 1];
      const command = tokens[i + 2];
      if (timeoutStr === undefined || command === undefined) break;

      const timeout = parseDecimalTimeout(timeoutStr);
      if (timeout !== null) {
        listeners.push({ timeout, onTimeout: command });
      }
      i += 3;
      if (tokens[i] === SWAYIDLE_EVENT.RESUME && tokens[i + 1] !== undefined) {
        i += 2;
      }
      continue;
    }

    if (keyword === SWAYIDLE_EVENT.LOCK) {
      if (tokens[i + 1] === undefined) break;

      lockCmd = tokens[i + 1];
      i += 2;
      continue;
    }

    if (SWAYIDLE_SINGLE_ARG_EVENTS.has(keyword)) {
      i += 2;
      continue;
    }

    i++;
  }

  return { lockCmd, listeners };
}

function parseSwayidleConfigLine(tokens: string[]): {
  listener?: IdleListener;
  lockCmd?: string;
} {
  if (tokens.length === 0) return {};

  const keyword = tokens[0];

  if (keyword === SWAYIDLE_EVENT.TIMEOUT) {
    const validArity =
      tokens.length === 3 || (tokens.length === 5 && tokens[3] === SWAYIDLE_EVENT.RESUME);
    if (!validArity) return {};

    const timeout = parseDecimalTimeout(tokens[1]);
    return timeout !== null ? { listener: { timeout, onTimeout: tokens[2] } } : {};
  }

  if (keyword === SWAYIDLE_EVENT.LOCK && tokens.length === 2) {
    return { lockCmd: tokens[1] };
  }

  return {};
}

export function parseSwayidleConfigFile(content: string): ParsedIdleConfig {
  const listeners: IdleListener[] = [];
  let lockCmd: string | null = null;

  const logicalLines = content.replace(/\\\r?\n/g, '').split(/\r?\n/);

  for (const rawLine of logicalLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const { tokens, unclosedQuote } = tokenizeShellWords({ input: trimmed, stripComments: true });
    if (unclosedQuote || tokens.length === 0) continue;

    const entry = parseSwayidleConfigLine(tokens);
    if (entry.listener) listeners.push(entry.listener);
    if (entry.lockCmd !== undefined) lockCmd = entry.lockCmd;
  }

  return { lockCmd, listeners };
}

function parseSwayidleArguments(cmdline: string[]): {
  explicitConfigArg: string | null;
  positionals: string[];
} {
  try {
    const parsed = parseArgs({
      args: cmdline.slice(1),
      options: {
        config: { type: 'string', short: 'C' },
        seat: { type: 'string', short: 'S' },
        wait: { type: 'boolean', short: 'w' },
        debug: { type: 'boolean', short: 'd' },
      },
      strict: false,
      allowPositionals: true,
    });
    const configVal = typeof parsed.values.config === 'string' ? parsed.values.config.trim() : '';
    return {
      explicitConfigArg: configVal || null,
      positionals: parsed.positionals,
    };
  } catch {
    return { explicitConfigArg: null, positionals: cmdline.slice(1) };
  }
}

function getDefaultSwayidleConfigCandidates(env: NodeJS.ProcessEnv): string[] {
  const home = env.HOME?.trim() || homedir();
  const candidates = [
    env.XDG_CONFIG_HOME?.trim()
      ? path.join(env.XDG_CONFIG_HOME.trim(), 'swayidle', 'config')
      : null,
    path.join(home, '.config', 'swayidle', 'config'),
    path.join(home, '.swayidle', 'config'),
    '/etc/swayidle/config',
  ].filter((candidate): candidate is string => Boolean(candidate));

  return [...new Set(candidates)];
}

function loadSwayidleFile({
  explicitConfigArg,
  env,
  cwd,
}: {
  explicitConfigArg: string | null;
  env: NodeJS.ProcessEnv;
  cwd?: string | null;
}): SwayidleFileLoad {
  if (explicitConfigArg) {
    const configPath = expandHomePath({ filePath: explicitConfigArg, env, cwd });
    try {
      const { content, mtimeMs } = readBoundedRegularFile({ filePath: configPath });
      return {
        ok: true,
        parsed: parseSwayidleConfigFile(content),
        configPath,
        configMtimeMs: mtimeMs,
      };
    } catch (error) {
      return { ok: false, configPath, error: errnoCode(error) ?? 'EIO' };
    }
  }

  for (const candidate of getDefaultSwayidleConfigCandidates(env)) {
    try {
      const { content, mtimeMs } = readBoundedRegularFile({ filePath: candidate });
      return {
        ok: true,
        parsed: parseSwayidleConfigFile(content),
        configPath: candidate,
        configMtimeMs: mtimeMs,
      };
    } catch {}
  }

  return {
    ok: true,
    parsed: { lockCmd: null, listeners: [] },
    configPath: null,
    configMtimeMs: null,
  };
}

function mergeSwayidleConfigs({
  cli,
  file,
}: {
  cli: ParsedIdleConfig;
  file: ParsedIdleConfig;
}): ParsedIdleConfig {
  // Upstream swayidle processes CLI args first, then appends/overrides from config file.
  return {
    listeners: [...cli.listeners, ...file.listeners],
    lockCmd: file.lockCmd ?? cli.lockCmd,
  };
}

export function resolveSwayidleConfig({
  cmdline,
  env = process.env,
  cwd,
}: {
  cmdline: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string | null;
}): SwayidleResolutionResult {
  const { explicitConfigArg, positionals } = parseSwayidleArguments(cmdline);
  const cliConfig = parseSwayidleCliEvents(positionals);
  const fileLoad = loadSwayidleFile({ explicitConfigArg, env, cwd });

  if (!fileLoad.ok) {
    return {
      parsed: { lockCmd: null, listeners: [] },
      configPath: fileLoad.configPath,
      configMtimeMs: null,
      explicitConfigError: fileLoad.error,
    };
  }

  return {
    parsed: mergeSwayidleConfigs({ cli: cliConfig, file: fileLoad.parsed }),
    configPath: fileLoad.configPath,
    configMtimeMs: fileLoad.configMtimeMs,
  };
}
