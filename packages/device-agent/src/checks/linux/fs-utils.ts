import { accessSync, closeSync, constants, fstatSync, openSync, readSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULT_MAX_CONFIG_BYTES = 256 * 1024;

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
