import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach } from 'vitest';
import type { SessionProcess } from './proc-utils';

export function useTempDir(prefix: string): () => string {
  const created: string[] = [];

  afterEach(() => {
    while (created.length > 0) {
      const dir = created.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  return () => {
    const dir = mkdtempSync(path.join(tmpdir(), prefix));
    created.push(dir);
    return dir;
  };
}

export function createSessionProcess(overrides: Partial<SessionProcess> = {}): SessionProcess {
  const comm = overrides.comm ?? 'hypridle';
  return {
    pid: '100',
    comm,
    cmdline: [comm],
    cwd: '/',
    env: {},
    startedAtMs: Date.now(),
    ...overrides,
  };
}
