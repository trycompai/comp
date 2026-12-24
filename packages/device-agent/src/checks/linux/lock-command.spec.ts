import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBoundedCheckResult, evaluateIdleListeners } from './idle-evaluation';
import { classifyLockCommand } from './lock-command';
import { tokenizeShellWords } from './shell-tokens';
import { useTempDir } from './test-fixtures';

const createTempDir = useTempDir('lock-cmd-bin-');

function createTempBin(name: string): string {
  const dir = createTempDir();
  writeFileSync(path.join(dir, name), '#!/bin/sh\n', { mode: 0o755 });
  return dir;
}

describe('tokenizeShellWords', () => {
  it('splits quotes/escapes and stops at unquoted # comments', () => {
    expect(
      tokenizeShellWords({
        input: `timeout 300 'swaylock -f' resume "hyprctl dispatch dpms on" # ignored`,
      }),
    ).toEqual({
      tokens: ['timeout', '300', 'swaylock -f', 'resume', 'hyprctl dispatch dpms on'],
      unclosedQuote: false,
    });
    expect(tokenizeShellWords({ input: `echo "unclosed` })).toEqual({
      tokens: [],
      unclosedQuote: true,
    });
  });
});

describe('classifyLockCommand', () => {
  it.each([
    ['hyprlock', { kind: 'direct', graceSeconds: 0 }],
    ['/usr/bin/hyprlock --immediate', { kind: 'direct', graceSeconds: 0 }],
    ['hyprlock --grace 30', { kind: 'direct', graceSeconds: 30 }],
    ['hyprlock --grace=60', { kind: 'direct', graceSeconds: 60 }],
    ['pidof hyprlock || hyprlock', { kind: 'direct', graceSeconds: 0 }],
    ['pgrep -x hyprlock >/dev/null 2>&1 || hyprlock', { kind: 'direct', graceSeconds: 0 }],
    ['swaylock -f -c 000000', { kind: 'direct', graceSeconds: 0 }],
    ['swaylock-effects --clock --grace 15', { kind: 'direct', graceSeconds: 15 }],
    ['gtklock -d', { kind: 'direct', graceSeconds: 0 }],
    ['waylock', { kind: 'direct', graceSeconds: 0 }],
    ['omarchy-lock-screen', { kind: 'direct', graceSeconds: 0 }],
    ['omarchy-system-lock', { kind: 'direct', graceSeconds: 0 }],
    ['omarchy system lock', { kind: 'direct', graceSeconds: 0 }],
    ['omarchy-shell -q lock lock', { kind: 'direct', graceSeconds: 0 }],
    ['WAYLAND_DISPLAY=wayland-1 exec hyprlock', { kind: 'direct', graceSeconds: 0 }],
    ['env WAYLAND_DISPLAY=wayland-1 hyprlock', { kind: 'direct', graceSeconds: 0 }],
    ['sh -c "pidof hyprlock || hyprlock"', { kind: 'direct', graceSeconds: 0 }],
    ['bash -lc "omarchy-system-lock"', { kind: 'direct', graceSeconds: 0 }],
    ['loginctl lock-session', { kind: 'loginctl' }],
    ['/usr/bin/loginctl lock-sessions', { kind: 'loginctl' }],
  ] as const)('accepts valid lock command %j', (command, expected) => {
    expect(classifyLockCommand({ command })).toEqual(expected);
  });

  it.each([
    '',
    'hyprctl dispatch dpms off',
    'echo hyprlock',
    'pkill hyprlock',
    'hyprlock --help',
    'hyprlock -h',
    'swaylock --version',
    'swaylock -v',
    'exit 0; hyprlock',
    'echo hi # ; hyprlock',
    'sleep 3600; hyprlock',
    'sh -nc hyprlock',
    'bash -nx -c hyprlock',
    'false && hyprlock',
    'true || hyprlock',
    ': || swaylock',
    'env WAYLAND_DISPLAY=wayland-1 exec hyprlock',
    'hyprlock --grace invalid',
    'loginctl lock-session other',
    'loginctl --host=remote lock-session',
    'loginctl suspend',
  ])('rejects non-locking or unsafe command %j', (command) => {
    expect(classifyLockCommand({ command })).toEqual({ kind: 'none' });
  });

  it('accepts loginctl lock-session with the active XDG_SESSION_ID only', () => {
    expect(
      classifyLockCommand({
        command: 'loginctl lock-session 42',
        env: { XDG_SESSION_ID: '42' },
      }),
    ).toEqual({ kind: 'loginctl' });
    expect(
      classifyLockCommand({
        command: 'loginctl lock-session 99',
        env: { XDG_SESSION_ID: '42' },
      }),
    ).toEqual({ kind: 'none' });
  });

  it('verifies executable presence when checkExecutable is enabled', () => {
    const binDir = createTempBin('hyprlock');
    expect(
      classifyLockCommand({
        command: 'hyprlock',
        env: { PATH: binDir },
        checkExecutable: true,
      }),
    ).toEqual({ kind: 'direct', graceSeconds: 0 });
    expect(
      classifyLockCommand({
        command: 'swaylock',
        env: { PATH: binDir },
        checkExecutable: true,
      }),
    ).toEqual({ kind: 'none' });
  });
});

describe('evaluateIdleListeners', () => {
  it('includes --grace in effective timeout calculation', () => {
    expect(
      evaluateIdleListeners({
        config: {
          lockCmd: null,
          listeners: [{ timeout: 600, onTimeout: 'hyprlock --grace 300' }],
        },
        maxIdleSeconds: 900,
      }),
    ).toEqual({ status: 'pass', timeoutSeconds: 900 });

    expect(
      evaluateIdleListeners({
        config: {
          lockCmd: null,
          listeners: [{ timeout: 600, onTimeout: 'hyprlock --grace 301' }],
        },
        maxIdleSeconds: 900,
      }),
    ).toEqual({ status: 'timeout_too_long', timeoutSeconds: 901 });
  });

  it('sanitizes unrecognized lock_cmd to executable basename without leaking args/secrets', () => {
    const result = evaluateIdleListeners({
      config: {
        lockCmd: 'API_SECRET=hunter2 /opt/custom/my-locker --token supersecret',
        listeners: [{ timeout: 300, onTimeout: 'loginctl lock-session' }],
      },
      maxIdleSeconds: 900,
    });
    expect(result).toEqual({
      status: 'unrecognized_lock_cmd',
      timeoutSeconds: 300,
      lockBin: 'my-locker',
    });
  });

  it('reports conditional_only when lock listeners are gated behind conditions', () => {
    const result = evaluateIdleListeners({
      config: {
        lockCmd: null,
        listeners: [{ timeout: 300, onTimeout: 'hyprlock', conditional: true }],
      },
      maxIdleSeconds: 900,
    });
    expect(result).toEqual({ status: 'conditional_only' });
  });
});

describe('buildBoundedCheckResult', () => {
  it('enforces backend CheckDetailsDto length limits with valid JSON raw', () => {
    const huge = 'x'.repeat(5000);
    const result = buildBoundedCheckResult({
      passed: false,
      method: huge,
      rawData: { desktop: huge, configPath: huge, extra: huge },
      message: huge,
    });
    expect(result.details.method.length).toBeLessThanOrEqual(100);
    expect(result.details.raw.length).toBeLessThanOrEqual(2000);
    expect(result.details.message.length).toBeLessThanOrEqual(1000);
    expect(() => JSON.parse(result.details.raw)).not.toThrow();
  });
});
