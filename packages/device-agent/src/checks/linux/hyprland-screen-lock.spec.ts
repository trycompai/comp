import { mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  checkOmarchyIdle: vi.fn(),
  isOmarchyInstalled: vi.fn(),
  findSessionProcesses: vi.fn(),
  execSync: vi.fn(),
}));

vi.mock('./omarchy-idle', () => ({
  checkOmarchyIdle: (...args: unknown[]) => mocks.checkOmarchyIdle(...args),
  isOmarchyInstalled: (...args: unknown[]) => mocks.isOmarchyInstalled(...args),
}));

vi.mock('./proc-utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./proc-utils')>();
  return {
    ...actual,
    findSessionProcesses: (...args: unknown[]) => mocks.findSessionProcesses(...args),
  };
});

vi.mock('node:child_process', () => ({
  execSync: (...args: unknown[]) => mocks.execSync(...args),
}));

import { checkHyprlandScreenLock, isHyprlandSession } from './hyprland-screen-lock';
import { LinuxScreenLockCheck } from './screen-lock';
import { createSessionProcess, useTempDir } from './test-fixtures';

const createTempDir = useTempDir('hyprland-check-test-');

function createFakeBinDir(binaries: string[]): string {
  const dir = createTempDir();
  for (const bin of binaries) {
    writeFileSync(path.join(dir, bin), '#!/bin/sh\n', { mode: 0o755 });
  }
  return dir;
}

beforeEach(() => {
  mocks.checkOmarchyIdle.mockReset().mockReturnValue(null);
  mocks.isOmarchyInstalled.mockReset().mockReturnValue(false);
  mocks.findSessionProcesses.mockReset().mockReturnValue(new Map());
  mocks.execSync.mockReset();
});

describe('isHyprlandSession', () => {
  it('detects Hyprland via XDG_CURRENT_DESKTOP, XDG_SESSION_DESKTOP, DESKTOP_SESSION, or signature', () => {
    expect(isHyprlandSession({ XDG_CURRENT_DESKTOP: 'Hyprland' })).toBe(true);
    expect(isHyprlandSession({ XDG_CURRENT_DESKTOP: 'UWSM:hyprland:wlroots' })).toBe(true);
    expect(isHyprlandSession({ XDG_SESSION_DESKTOP: 'Hyprland' })).toBe(true);
    expect(isHyprlandSession({ DESKTOP_SESSION: 'hyprland' })).toBe(true);
    expect(isHyprlandSession({ HYPRLAND_INSTANCE_SIGNATURE: 'abc_123' })).toBe(true);
    expect(isHyprlandSession({ XDG_CURRENT_DESKTOP: 'GNOME' })).toBe(false);
  });

  it('falls back to active Hyprland process detection when desktop env vars are stripped', () => {
    mocks.findSessionProcesses.mockReturnValue(
      new Map([
        ['Hyprland', [createSessionProcess({ pid: '1', comm: 'Hyprland', startedAtMs: 0 })]],
      ]),
    );
    expect(isHyprlandSession({})).toBe(true);
  });
});

describe('checkHyprlandScreenLock', () => {
  it('checks hypridle and fails if hypridle.conf was edited after hypridle started', () => {
    const root = createTempDir();
    const binDir = createFakeBinDir(['hyprlock', 'loginctl']);
    const hyprDir = path.join(root, '.config', 'hypr');
    mkdirSync(hyprDir, { recursive: true });
    const confPath = path.join(hyprDir, 'hypridle.conf');
    writeFileSync(
      confPath,
      'general {\n  lock_cmd = pidof hyprlock || hyprlock\n}\nlistener {\n  timeout = 300\n  on-timeout = loginctl lock-session\n}\n',
    );
    const past = new Date(Date.now() - 60_000);
    utimesSync(confPath, past, past);

    const hypridleProc = createSessionProcess({
      comm: 'hypridle',
      cwd: root,
      env: { PATH: binDir },
      startedAtMs: Date.now() - 10_000,
    });
    mocks.findSessionProcesses.mockReturnValue(
      new Map([
        ['hypridle', [hypridleProc]],
        ['swayidle', []],
      ]),
    );

    const env = {
      HOME: root,
      XDG_CONFIG_HOME: path.join(root, '.config'),
      XDG_CURRENT_DESKTOP: 'Hyprland',
    };
    expect(checkHyprlandScreenLock(env).passed).toBe(true);

    const future = new Date(Date.now() + 10_000);
    utimesSync(confPath, future, future);
    const staleResult = checkHyprlandScreenLock(env);
    expect(staleResult.passed).toBe(false);
    expect(staleResult.details.message).toContain('restart hypridle');
  });

  it('continues to swayidle when hypridle is running without a lock listener', () => {
    const root = createTempDir();
    const binDir = createFakeBinDir(['swaylock']);
    const hyprDir = path.join(root, '.config', 'hypr');
    mkdirSync(hyprDir, { recursive: true });
    const confPath = path.join(hyprDir, 'hypridle.conf');
    writeFileSync(
      confPath,
      'listener {\n  timeout = 150\n  on-timeout = brightnessctl -s set 10\n}\n',
    );
    const past = new Date(Date.now() - 60_000);
    utimesSync(confPath, past, past);

    const hypridleProc = createSessionProcess({
      comm: 'hypridle',
      cwd: root,
      env: { PATH: binDir },
    });
    const swayidleProc = createSessionProcess({
      pid: '200',
      comm: 'swayidle',
      cmdline: ['swayidle', '-w', 'timeout', '600', 'swaylock -f'],
      cwd: root,
      env: { PATH: binDir },
    });
    mocks.findSessionProcesses.mockReturnValue(
      new Map([
        ['hypridle', [hypridleProc]],
        ['swayidle', [swayidleProc]],
      ]),
    );

    const result = checkHyprlandScreenLock({
      HOME: root,
      XDG_CONFIG_HOME: path.join(root, '.config'),
      XDG_CURRENT_DESKTOP: 'Hyprland',
    });
    expect(result.passed).toBe(true);
    expect(result.details.method).toBe('swayidle (Hyprland)');
  });
});

describe('LinuxScreenLockCheck on Hyprland', () => {
  const originalDesktop = process.env.XDG_CURRENT_DESKTOP;
  const originalSig = process.env.HYPRLAND_INSTANCE_SIGNATURE;

  afterEach(() => {
    if (originalDesktop === undefined) delete process.env.XDG_CURRENT_DESKTOP;
    else process.env.XDG_CURRENT_DESKTOP = originalDesktop;
    if (originalSig === undefined) delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
    else process.env.HYPRLAND_INSTANCE_SIGNATURE = originalSig;
  });

  it('never falls through to GNOME gsettings on a Hyprland session', async () => {
    process.env.XDG_CURRENT_DESKTOP = 'Hyprland';
    delete process.env.HYPRLAND_INSTANCE_SIGNATURE;
    mocks.execSync.mockReturnValue('uint32 300');

    const result = await new LinuxScreenLockCheck().run();
    expect(result.passed).toBe(false);
    expect(mocks.execSync).not.toHaveBeenCalled();
  });
});
