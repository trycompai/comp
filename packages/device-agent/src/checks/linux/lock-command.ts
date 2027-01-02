import { posix as posixPath } from 'node:path';
import type { ValueOf } from '../../shared/types';
import { isExecutableInPath } from './proc-utils';
import {
  SHELL_OPERATOR,
  splitConservativeShellCommand,
  stripShellRedirections,
} from './shell-tokens';

export const LOCK_COMMAND_KIND = {
  DIRECT: 'direct',
  LOGINCTL: 'loginctl',
  NONE: 'none',
} as const;

export type LockCommandKind = ValueOf<typeof LOCK_COMMAND_KIND>;

export type LockCommandClassification =
  | { kind: typeof LOCK_COMMAND_KIND.DIRECT; graceSeconds: number }
  | { kind: typeof LOCK_COMMAND_KIND.LOGINCTL }
  | { kind: typeof LOCK_COMMAND_KIND.NONE };

const LOGINCTL_SUBCOMMAND = {
  LOCK_SESSION: 'lock-session',
  LOCK_SESSIONS: 'lock-sessions',
} as const;

const DIRECT_LOCKER_BINARIES = new Set([
  'hyprlock',
  'swaylock',
  'swaylock-effects',
  'gtklock',
  'waylock',
  'omarchy-lock-screen',
  'omarchy-system-lock',
]);

const GRACE_LOCKERS = new Set(['hyprlock', 'swaylock-effects']);
const GUARD_BINARIES = new Set(['pidof', 'pgrep']);
const SHELL_WRAPPERS = new Set(['sh', 'bash', 'dash', 'zsh']);
const SAFE_SHELL_C_FLAGS = new Set(['-c', '-lc', '-cl']);
const NON_LOCKING_FLAGS = new Set(['-h', '--help', '-v', '-V', '--version', '--help-all']);
const MAX_SHELL_UNWRAP_DEPTH = 1;

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const DECIMAL_INTEGER = /^\d+$/;

const NONE_CLASSIFICATION: LockCommandClassification = { kind: LOCK_COMMAND_KIND.NONE };

function consumeEnvOptions({ tokens, start }: { tokens: string[]; start: number }): number | null {
  let idx = start;
  while (idx < tokens.length) {
    const arg = tokens[idx];
    if (arg === '--') return idx + 1;

    if (arg === '-u' || arg === '--unset') {
      idx += 2;
      continue;
    }

    if (arg === '-i' || ENV_ASSIGNMENT.test(arg)) {
      idx++;
      continue;
    }

    if (arg.startsWith('-')) return null;

    break;
  }
  return idx;
}

function unwrapPrefix({ tokens }: { tokens: string[] }): string[] | null {
  let idx = 0;
  let sawEnv = false;

  while (idx < tokens.length) {
    const token = tokens[idx];
    if (ENV_ASSIGNMENT.test(token)) {
      idx++;
      continue;
    }

    const base = posixPath.basename(token);
    if (base === 'env' && !sawEnv) {
      sawEnv = true;
      const nextIdx = consumeEnvOptions({ tokens, start: idx + 1 });
      if (nextIdx === null) return null;

      idx = nextIdx;
      continue;
    }

    if (base === 'exec') {
      if (sawEnv) return null;

      idx += tokens[idx + 1] === '--' ? 2 : 1;
      continue;
    }

    break;
  }

  return tokens.slice(idx);
}

function normalizeCommandTokens(tokens: string[]): string[] | null {
  return unwrapPrefix({ tokens: stripShellRedirections(tokens) });
}

function parseGraceSeconds({ bin, args }: { bin: string; args: string[] }): number | null {
  if (!GRACE_LOCKERS.has(bin)) return 0;

  let grace = 0;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    let rawValue: string | undefined;

    if (arg === '--grace') {
      rawValue = args[i + 1];
      i++;
    } else if (arg.startsWith('--grace=')) {
      rawValue = arg.slice('--grace='.length);
    } else {
      continue;
    }

    if (!rawValue || !DECIMAL_INTEGER.test(rawValue)) return null;

    grace = Number(rawValue);
  }

  return Number.isSafeInteger(grace) ? grace : null;
}

function isRemoteLoginctlOption(arg: string): boolean {
  return (
    arg === '-H' ||
    arg === '--host' ||
    arg.startsWith('--host=') ||
    arg === '-M' ||
    arg === '--machine' ||
    arg.startsWith('--machine=')
  );
}

function hasValidLoginctlArgs({ args, env }: { args: string[]; env: NodeJS.ProcessEnv }): boolean {
  const positionals: string[] = [];
  for (const arg of args) {
    if (NON_LOCKING_FLAGS.has(arg) || isRemoteLoginctlOption(arg)) return false;

    if (!arg.startsWith('-')) positionals.push(arg);
  }

  const subcommand = positionals[0];
  if (subcommand === LOGINCTL_SUBCOMMAND.LOCK_SESSIONS) {
    return positionals.length === 1;
  }

  if (subcommand !== LOGINCTL_SUBCOMMAND.LOCK_SESSION) return false;

  if (positionals.length === 1) return true;

  const currentSession = env.XDG_SESSION_ID?.trim();
  return positionals.length === 2 && Boolean(currentSession) && positionals[1] === currentSession;
}

function isOmarchyLockInvocation({ bin, args }: { bin: string; args: string[] }): boolean {
  const positionals = args.filter((arg) => !arg.startsWith('-'));
  if (positionals.length !== 2) return false;

  if (bin === 'omarchy') return positionals[0] === 'system' && positionals[1] === 'lock';

  if (bin === 'omarchy-shell') return positionals[0] === 'lock' && positionals[1] === 'lock';

  return false;
}

function classifySingleSegment({
  tokens,
  depth,
  env,
  checkExecutable,
}: {
  tokens: string[];
  depth: number;
  env: NodeJS.ProcessEnv;
  checkExecutable: boolean;
}): LockCommandClassification {
  const effective = normalizeCommandTokens(tokens);
  if (!effective || effective.length === 0) return NONE_CLASSIFICATION;

  const [rawBin, ...args] = effective;
  const bin = posixPath.basename(rawBin);

  if (args.some((arg) => NON_LOCKING_FLAGS.has(arg))) {
    return NONE_CLASSIFICATION;
  }

  const verifyBinary = (): boolean =>
    !checkExecutable || isExecutableInPath({ binary: rawBin, env });

  if (DIRECT_LOCKER_BINARIES.has(bin)) {
    const graceSeconds = parseGraceSeconds({ bin, args });
    if (graceSeconds === null || !verifyBinary()) return NONE_CLASSIFICATION;

    return { kind: LOCK_COMMAND_KIND.DIRECT, graceSeconds };
  }

  if (isOmarchyLockInvocation({ bin, args })) {
    return verifyBinary()
      ? { kind: LOCK_COMMAND_KIND.DIRECT, graceSeconds: 0 }
      : NONE_CLASSIFICATION;
  }

  if (bin === 'loginctl' && hasValidLoginctlArgs({ args, env })) {
    return verifyBinary() ? { kind: LOCK_COMMAND_KIND.LOGINCTL } : NONE_CLASSIFICATION;
  }

  if (depth >= MAX_SHELL_UNWRAP_DEPTH || !SHELL_WRAPPERS.has(bin)) return NONE_CLASSIFICATION;

  if (args.length !== 2 || !SAFE_SHELL_C_FLAGS.has(args[0]) || !verifyBinary()) {
    return NONE_CLASSIFICATION;
  }

  return classifyLockCommandInner({ command: args[1], depth: depth + 1, env, checkExecutable });
}

function isRecognizedGuardSegment(tokens: string[]): boolean {
  const effective = normalizeCommandTokens(tokens);
  if (!effective || effective.length < 2) return false;

  return GUARD_BINARIES.has(posixPath.basename(effective[0]));
}

function classifyLockCommandInner({
  command,
  depth,
  env,
  checkExecutable,
}: {
  command: string;
  depth: number;
  env: NodeJS.ProcessEnv;
  checkExecutable: boolean;
}): LockCommandClassification {
  const { segments, unsupportedSyntax } = splitConservativeShellCommand(command);
  if (unsupportedSyntax || segments.length === 0) return NONE_CLASSIFICATION;

  if (segments.length === 1) {
    return classifySingleSegment({ tokens: segments[0].tokens, depth, env, checkExecutable });
  }

  if (
    segments.length === 2 &&
    segments[1].operator === SHELL_OPERATOR.OR &&
    isRecognizedGuardSegment(segments[0].tokens)
  ) {
    return classifySingleSegment({ tokens: segments[1].tokens, depth, env, checkExecutable });
  }

  return NONE_CLASSIFICATION;
}

export function classifyLockCommand({
  command,
  env = process.env,
  checkExecutable = false,
}: {
  command: string;
  env?: NodeJS.ProcessEnv;
  checkExecutable?: boolean;
}): LockCommandClassification {
  if (!command.trim()) return NONE_CLASSIFICATION;

  return classifyLockCommandInner({ command, depth: 0, env, checkExecutable });
}

export function extractSanitizedCommandName(command: string): string | null {
  const { segments } = splitConservativeShellCommand(command);
  if (segments.length === 0) return null;

  const effective = normalizeCommandTokens(segments[0].tokens);
  if (!effective || effective.length === 0) return null;

  const base = posixPath.basename(effective[0]).replace(/[^A-Za-z0-9._-]/g, '');
  return base || null;
}
