import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULT_MAX_CONFIG_BYTES = 256 * 1024;
const ACTIVE_PROC_STATES = new Set(['R', 'S', 'D', 'I']);
const DELETED_EXE_SUFFIX = ' (deleted)';

export interface SessionProcess {
  pid: string;
  comm: string;
  cmdline: string[];
  cwd: string | null;
  env: NodeJS.ProcessEnv;
  startedAtMs: number;
}

export interface BoundedFileRead {
  content: string;
  mtimeMs: number;
}

export function errnoCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    return error.code;
  }
  return undefined;
}

function createErrnoError({
  message,
  code,
}: {
  message: string;
  code: string;
}): NodeJS.ErrnoException {
  const err = new Error(message) as NodeJS.ErrnoException;
  err.code = code;
  return err;
}

export function expandHomePath({
  filePath,
  env = process.env,
  cwd,
}: {
  filePath: string;
  env?: NodeJS.ProcessEnv;
  cwd?: string | null;
}): string {
  if (filePath === '~' || filePath.startsWith('~/')) {
    const home = env.HOME?.trim() || homedir();
    return path.join(home, filePath.slice(1));
  }
  if (cwd && !path.isAbsolute(filePath)) {
    return path.resolve(cwd, filePath);
  }
  return filePath;
}

function readBoundedContents({ fd, maxBytes }: { fd: number; maxBytes: number }): string {
  const chunks: Buffer[] = [];
  const buf = Buffer.alloc(Math.min(maxBytes + 1, 16384));
  let total = 0;

  while (true) {
    const bytesRead = readSync(fd, buf, 0, buf.length, null);
    if (bytesRead === 0) break;
    total += bytesRead;
    if (total > maxBytes) {
      throw createErrnoError({ message: 'File exceeds maximum allowed size', code: 'EFBIG' });
    }
    chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
  }

  return Buffer.concat(chunks, total).toString('utf-8');
}

export function readBoundedRegularFile({
  filePath,
  maxBytes = DEFAULT_MAX_CONFIG_BYTES,
}: {
  filePath: string;
  maxBytes?: number;
}): BoundedFileRead {
  const fd = openSync(filePath, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stats = fstatSync(fd);
    if (!stats.isFile()) {
      throw createErrnoError({ message: 'Not a regular file', code: 'EINVAL' });
    }
    if (stats.size > maxBytes) {
      throw createErrnoError({ message: 'File exceeds maximum allowed size', code: 'EFBIG' });
    }
    return {
      content: readBoundedContents({ fd, maxBytes }),
      mtimeMs: stats.mtimeMs,
    };
  } finally {
    closeSync(fd);
  }
}

function isExecutableRegularFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function isExecutableInPath({
  binary,
  env = process.env,
}: {
  binary: string;
  env?: NodeJS.ProcessEnv;
}): boolean {
  if (!binary) return false;
  if (binary.includes('/')) {
    return isExecutableRegularFile(binary);
  }

  const searchPath = env.PATH ?? '/usr/local/bin:/usr/bin:/bin';
  return searchPath
    .split(path.delimiter)
    .filter(Boolean)
    .some((dir) => isExecutableRegularFile(path.join(dir, binary)));
}

function parseProcState(statContent: string): string | null {
  const closeParen = statContent.lastIndexOf(')');
  if (closeParen === -1) return null;
  const after = statContent.slice(closeParen + 1).trimStart();
  return after.length > 0 ? after[0] : null;
}

function parseProcEnviron(raw: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const entry of raw.split('\0')) {
    const eq = entry.indexOf('=');
    if (eq <= 0) continue;
    env[entry.slice(0, eq)] = entry.slice(eq + 1);
  }
  return env;
}

function readOptionalProcEnviron(procDir: string): NodeJS.ProcessEnv {
  try {
    return parseProcEnviron(readFileSync(`${procDir}/environ`, 'utf-8'));
  } catch {
    return {};
  }
}

function readOptionalProcCwd(procDir: string): string | null {
  try {
    return readlinkSync(`${procDir}/cwd`);
  } catch {
    return null;
  }
}

function matchesActiveSession({
  procEnv,
  sessionEnv,
  requireWaylandDisplay,
}: {
  procEnv: NodeJS.ProcessEnv;
  sessionEnv: NodeJS.ProcessEnv;
  requireWaylandDisplay: boolean;
}): boolean {
  const expectedSessionId = sessionEnv.XDG_SESSION_ID?.trim();
  const procSessionId = procEnv.XDG_SESSION_ID?.trim();
  if (expectedSessionId && procSessionId && expectedSessionId !== procSessionId) {
    return false;
  }

  const expectedSig = sessionEnv.HYPRLAND_INSTANCE_SIGNATURE?.trim();
  const procSig = procEnv.HYPRLAND_INSTANCE_SIGNATURE?.trim();
  if (expectedSig && procSig && expectedSig !== procSig) {
    return false;
  }

  const expectedDisplay = sessionEnv.WAYLAND_DISPLAY?.trim();
  const procDisplay = procEnv.WAYLAND_DISPLAY?.trim();
  if (expectedDisplay && procDisplay && expectedDisplay !== procDisplay) {
    return false;
  }

  const hasMatchingSignature = Boolean(expectedSig && procSig === expectedSig);
  const missingRequiredDisplay =
    requireWaylandDisplay && Boolean(expectedDisplay) && !procDisplay && !hasMatchingSignature;

  return !missingRequiredDisplay;
}

function normalizeExeBasename(exePath: string): string {
  const cleaned = exePath.endsWith(DELETED_EXE_SUFFIX)
    ? exePath.slice(0, -DELETED_EXE_SUFFIX.length)
    : exePath;
  return path.posix.basename(cleaned);
}

function readSessionProcess({
  pid,
  uid,
  wanted,
  sessionEnv,
  requireWaylandDisplay,
}: {
  pid: string;
  uid: number;
  wanted: ReadonlySet<string>;
  sessionEnv: NodeJS.ProcessEnv;
  requireWaylandDisplay: boolean;
}): SessionProcess | null {
  try {
    const procDir = `/proc/${pid}`;
    const stats = statSync(procDir);
    if (stats.uid !== uid) return null;

    const comm = readFileSync(`${procDir}/comm`, 'utf-8').trim();
    if (!wanted.has(comm)) return null;

    const state = parseProcState(readFileSync(`${procDir}/stat`, 'utf-8'));
    if (!state || !ACTIVE_PROC_STATES.has(state)) return null;

    if (normalizeExeBasename(readlinkSync(`${procDir}/exe`)) !== comm) return null;

    const rawCmdline = readFileSync(`${procDir}/cmdline`, 'utf-8');
    if (!rawCmdline) return null;

    const procEnv = readOptionalProcEnviron(procDir);
    if (!matchesActiveSession({ procEnv, sessionEnv, requireWaylandDisplay })) return null;

    return {
      pid,
      comm,
      cmdline: rawCmdline.replace(/\0+$/, '').split('\0'),
      cwd: readOptionalProcCwd(procDir),
      env: procEnv,
      startedAtMs: stats.mtimeMs,
    };
  } catch {
    return null;
  }
}

export function findSessionProcesses({
  commNames,
  sessionEnv = process.env,
  requireWaylandDisplay = true,
}: {
  commNames: readonly string[];
  sessionEnv?: NodeJS.ProcessEnv;
  requireWaylandDisplay?: boolean;
}): Map<string, SessionProcess[]> {
  const results = new Map<string, SessionProcess[]>(commNames.map((name) => [name, []]));
  const uid = process.getuid?.();
  if (uid === undefined || commNames.length === 0) return results;

  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch {
    return results;
  }

  const wanted = new Set(commNames);
  for (const pid of entries) {
    if (!/^\d+$/.test(pid)) continue;
    const proc = readSessionProcess({ pid, uid, wanted, sessionEnv, requireWaylandDisplay });
    if (proc) results.get(proc.comm)?.push(proc);
  }

  return results;
}
