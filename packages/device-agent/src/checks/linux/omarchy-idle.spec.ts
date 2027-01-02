import { lstatSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const execFileSyncMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  execFileSync: (...args: unknown[]) => execFileSyncMock(...args),
}));

import { remediateOmarchyIdle } from '../../remediations/linux/omarchy-screen-lock';
import { checkOmarchyIdle } from './omarchy-idle';
import { useTempDir } from './test-fixtures';

const createTempDir = useTempDir('omarchy-idle-test-');
const LOCK_OK = JSON.stringify({ locked: false, passwordPam: true });

function idleJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    enabled: true,
    stayAwake: false,
    stayAwakeStateLoaded: true,
    lock: 300,
    screensaver: 150,
    appInhibitors: [],
    ...overrides,
  });
}

function createFakeOmarchyEnv(): { root: string; omarchyPath: string; env: NodeJS.ProcessEnv } {
  const root = createTempDir();
  const omarchyPath = path.join(root, 'omarchy');
  mkdirSync(path.join(omarchyPath, 'bin'), { recursive: true });
  mkdirSync(path.join(omarchyPath, 'config', 'omarchy'), { recursive: true });
  mkdirSync(path.join(omarchyPath, 'shell'), { recursive: true });

  writeFileSync(path.join(omarchyPath, 'bin', 'omarchy-shell'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(path.join(omarchyPath, 'shell', 'shell.qml'), '// shell\n');
  writeFileSync(
    path.join(omarchyPath, 'config', 'omarchy', 'shell.json'),
    JSON.stringify({ version: 1, idle: { screensaver: 150, lock: 300 }, bar: { position: 'top' } }),
  );

  return {
    root,
    omarchyPath,
    env: { HOME: root, OMARCHY_PATH: omarchyPath, PATH: '' },
  };
}

beforeEach(() => {
  execFileSyncMock.mockReset();
});

describe('checkOmarchyIdle', () => {
  it('passes when idle <= 900s, stayAwake is false, and lock service has passwordPam', () => {
    const { env } = createFakeOmarchyEnv();
    execFileSyncMock
      .mockReturnValueOnce(idleJson({ enabled: false, appInhibitors: [{ app: 'google-chrome' }] }))
      .mockReturnValueOnce(LOCK_OK);

    const result = checkOmarchyIdle(env);
    expect(result?.passed).toBe(true);
    expect(result?.details.method).toBe('omarchy-shell (Omarchy)');
  });

  it('fails when omarchy.lock plugin is unreachable', () => {
    const { env } = createFakeOmarchyEnv();
    execFileSyncMock.mockReturnValueOnce(idleJson()).mockImplementationOnce(() => {
      throw new Error('Target not found.');
    });

    const result = checkOmarchyIdle(env);
    expect(result?.passed).toBe(false);
    expect(result?.details.message).toContain('omarchy.lock');
  });

  it('fails when omarchy.lock reports missing passwordPam', () => {
    const { env } = createFakeOmarchyEnv();
    execFileSyncMock
      .mockReturnValueOnce(idleJson())
      .mockReturnValueOnce(JSON.stringify({ locked: false, passwordPam: false }));

    const result = checkOmarchyIdle(env);
    expect(result?.passed).toBe(false);
    expect(result?.details.message).toContain('PAM');
  });

  it.each([
    ['Stay Awake is enabled', { enabled: false, stayAwake: true }],
    ['idle.lock is 0', { lock: 0 }],
    ['idle.lock exceeds 900s', { lock: 901 }],
    ['stayAwakeStateLoaded is false', { stayAwakeStateLoaded: false }],
  ])('fails when %s', (_, overrides) => {
    const { env } = createFakeOmarchyEnv();
    execFileSyncMock.mockReturnValueOnce(idleJson(overrides)).mockReturnValueOnce(LOCK_OK);

    expect(checkOmarchyIdle(env)?.passed).toBe(false);
  });

  it('returns null when stayAwakeStateLoaded is omitted from IPC payload', () => {
    const { env } = createFakeOmarchyEnv();
    execFileSyncMock.mockReturnValueOnce(
      JSON.stringify({ enabled: true, stayAwake: false, lock: 300 }),
    );
    expect(checkOmarchyIdle(env)).toBeNull();
  });

  it('normalizes OMARCHY_PATH when invoking omarchy-shell', () => {
    execFileSyncMock.mockReturnValueOnce(idleJson()).mockReturnValueOnce(LOCK_OK);

    checkOmarchyIdle({ HOME: '/tmp', PATH: '' });
    expect(execFileSyncMock.mock.calls[0][2]).toMatchObject({
      env: expect.objectContaining({ OMARCHY_PATH: '/usr/share/omarchy' }),
    });
  });
});

describe('remediateOmarchyIdle', () => {
  it('atomically updates shell.json preserving symlink and mode, and disables Stay Awake', () => {
    const { root, env } = createFakeOmarchyEnv();
    const dotfilesDir = path.join(root, 'dotfiles');
    const configDir = path.join(root, '.config', 'omarchy');
    mkdirSync(dotfilesDir, { recursive: true });
    mkdirSync(configDir, { recursive: true });

    const realFile = path.join(dotfilesDir, 'shell.json');
    const symlinkPath = path.join(configDir, 'shell.json');
    writeFileSync(
      realFile,
      JSON.stringify({
        version: 1,
        idle: { screensaver: 150, lock: 1800 },
        bar: { position: 'bottom' },
      }),
      { mode: 0o600 },
    );
    symlinkSync(realFile, symlinkPath);

    execFileSyncMock
      .mockReturnValueOnce(idleJson({ enabled: false, stayAwake: true, lock: 1800 }))
      .mockReturnValueOnce(LOCK_OK)
      .mockReturnValueOnce('enabled')
      .mockReturnValueOnce(idleJson({ lock: 900 }));

    const result = remediateOmarchyIdle({ env });
    expect(result.success).toBe(true);
    expect(lstatSync(symlinkPath).isSymbolicLink()).toBe(true);
    expect(statSync(realFile).mode & 0o777).toBe(0o600);

    const updated = JSON.parse(readFileSync(realFile, 'utf-8'));
    expect(updated.idle).toEqual({ screensaver: 150, lock: 900 });
    expect(updated.bar).toEqual({ position: 'bottom' });
  });

  it('refuses to overwrite a dangling symlink', () => {
    const { root, env } = createFakeOmarchyEnv();
    const configDir = path.join(root, '.config', 'omarchy');
    mkdirSync(configDir, { recursive: true });
    symlinkSync(path.join(root, 'nonexistent.json'), path.join(configDir, 'shell.json'));

    execFileSyncMock.mockReturnValueOnce(idleJson({ lock: 0 })).mockReturnValueOnce(LOCK_OK);

    const result = remediateOmarchyIdle({ env });
    expect(result.success).toBe(false);
    expect(result.message).toContain('dangling symlink');
  });

  it('never relaxes a stricter valid on-disk idle.lock timeout', () => {
    const { root, env } = createFakeOmarchyEnv();
    const configDir = path.join(root, '.config', 'omarchy');
    mkdirSync(configDir, { recursive: true });
    const configPath = path.join(configDir, 'shell.json');
    const stricter = JSON.stringify({ version: 1, idle: { lock: 300 } });
    writeFileSync(configPath, stricter);

    execFileSyncMock
      .mockReturnValueOnce(idleJson({ lock: 1800 }))
      .mockReturnValueOnce(LOCK_OK)
      .mockReturnValueOnce(idleJson({ lock: 300 }));

    const result = remediateOmarchyIdle({ env });
    expect(result.success).toBe(true);
    expect(readFileSync(configPath, 'utf-8')).toBe(stricter);
  });

  it('fails when stayAwakeStateLoaded is false', () => {
    const { env } = createFakeOmarchyEnv();
    execFileSyncMock
      .mockReturnValueOnce(idleJson({ enabled: false, stayAwakeStateLoaded: false }))
      .mockReturnValueOnce(LOCK_OK);

    expect(remediateOmarchyIdle({ env }).success).toBe(false);
  });

  it('reports partial completion if shell.json update succeeds but idle enable throws', () => {
    const { root, env } = createFakeOmarchyEnv();
    execFileSyncMock
      .mockReturnValueOnce(idleJson({ enabled: false, stayAwake: true, lock: 0 }))
      .mockReturnValueOnce(LOCK_OK)
      .mockImplementationOnce(() => {
        throw new Error('ipc timeout');
      });

    const partial = remediateOmarchyIdle({ env });
    expect(partial.success).toBe(false);
    expect(partial.message).toContain('Completed (set idle.lock to 900 seconds)');
    expect(
      JSON.parse(readFileSync(path.join(root, '.config', 'omarchy', 'shell.json'), 'utf-8')).idle
        .lock,
    ).toBe(900);
  });
});
