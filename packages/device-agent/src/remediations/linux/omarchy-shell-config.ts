import { randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  DEFAULT_OMARCHY_PATH,
  isPlainObject,
  OMARCHY_MAX_IDLE_TIME_SECONDS,
} from '../../checks/linux/omarchy-idle';
import { errnoCode, readBoundedRegularFile } from '../../checks/linux/proc-utils';

interface ResolvedTarget {
  targetPath: string;
  sourcePath: string;
  existed: boolean;
  mode: number;
}

function isCompliantTimeout(value: unknown): boolean {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= OMARCHY_MAX_IDLE_TIME_SECONDS
  );
}

function resolveSymlinkTarget(userConfigPath: string): ResolvedTarget | { error: string } {
  let realTarget: string;
  try {
    realTarget = realpathSync(userConfigPath);
  } catch {
    return { error: `Refusing to overwrite dangling symlink at ${userConfigPath}` };
  }

  const targetStat = statSync(realTarget);
  if (!targetStat.isFile()) {
    return { error: `Refusing to overwrite non-regular symlink target at ${userConfigPath}` };
  }

  return {
    targetPath: realTarget,
    sourcePath: realTarget,
    existed: true,
    mode: targetStat.mode & 0o777,
  };
}

function resolveValidatedTarget(env: NodeJS.ProcessEnv): ResolvedTarget | { error: string } {
  const home = env.HOME?.trim() || homedir();
  const userConfigPath = path.join(home, '.config', 'omarchy', 'shell.json');
  const defaultConfigPath = path.join(
    env.OMARCHY_PATH?.trim() || DEFAULT_OMARCHY_PATH,
    'config',
    'omarchy',
    'shell.json',
  );

  let lstat: ReturnType<typeof lstatSync> | null = null;
  try {
    lstat = lstatSync(userConfigPath);
  } catch (error) {
    const code = errnoCode(error);
    if (code !== 'ENOENT') {
      return { error: `Cannot inspect ${userConfigPath}: ${code || 'unknown error'}` };
    }
  }

  if (!lstat) {
    return {
      targetPath: userConfigPath,
      sourcePath: defaultConfigPath,
      existed: false,
      mode: 0o600,
    };
  }

  if (lstat.isSymbolicLink()) {
    return resolveSymlinkTarget(userConfigPath);
  }

  if (!lstat.isFile()) {
    return { error: `Refusing to overwrite non-regular file at ${userConfigPath}` };
  }

  return {
    targetPath: userConfigPath,
    sourcePath: userConfigPath,
    existed: true,
    mode: lstat.mode & 0o777,
  };
}

function atomicWriteFile({
  targetPath,
  content,
  mode,
}: {
  targetPath: string;
  content: string;
  mode: number;
}): void {
  const dir = path.dirname(targetPath);
  mkdirSync(dir, { recursive: true });

  const tmpName = `.${path.basename(targetPath)}.comp-tmp-${process.pid}-${randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  let fd: number | null = null;

  try {
    fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, mode);
    writeFileSync(fd, content, { encoding: 'utf-8' });
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(tmpPath, targetPath);
  } catch (error) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {}
    }
    try {
      unlinkSync(tmpPath);
    } catch {}
    throw error;
  }
}

export function updateOmarchyShellLockTimeout(
  env: NodeJS.ProcessEnv,
): { updated: boolean } | { error: string } {
  const resolved = resolveValidatedTarget(env);
  if ('error' in resolved) return resolved;

  let parsed: unknown;
  try {
    const { content } = readBoundedRegularFile({ filePath: resolved.sourcePath });
    parsed = JSON.parse(content);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `Cannot update ${resolved.sourcePath}: ${detail}` };
  }

  if (!isPlainObject(parsed) || parsed.version !== 1) {
    return {
      error: `Cannot update ${resolved.sourcePath}: expected a version 1 Omarchy shell.json object`,
    };
  }

  const existingIdle = isPlainObject(parsed.idle) ? parsed.idle : {};
  if (resolved.existed && isCompliantTimeout(existingIdle.lock)) {
    return { updated: false };
  }

  const updatedConfig: Record<string, unknown> = {
    ...parsed,
    idle: { ...existingIdle, lock: OMARCHY_MAX_IDLE_TIME_SECONDS },
  };

  try {
    atomicWriteFile({
      targetPath: resolved.targetPath,
      content: `${JSON.stringify(updatedConfig, null, 2)}\n`,
      mode: resolved.mode,
    });
    return { updated: true };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { error: `Failed to write ${resolved.targetPath}: ${detail}` };
  }
}
