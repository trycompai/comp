import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateIdleListeners } from './idle-evaluation';
import { parseSwayidleConfigFile, resolveSwayidleConfig } from './swayidle-config';
import { useTempDir } from './test-fixtures';

const createTempDir = useTempDir('swayidle-test-');

describe('parseSwayidleConfigFile', () => {
  it('parses one event per line with comments and line continuations', () => {
    const content = `
# Comment line
timeout 300 'loginctl lock-session'
timeout 600 'hyprctl dispatch dpms off' \\
  resume 'hyprctl dispatch dpms on'
lock 'swaylock -f -c 000000'
before-sleep 'loginctl lock-session'
`;
    const parsed = parseSwayidleConfigFile(content);
    expect(parsed.lockCmd).toBe('swaylock -f -c 000000');
    expect(parsed.listeners).toEqual([
      { timeout: 300, onTimeout: 'loginctl lock-session' },
      { timeout: 600, onTimeout: 'hyprctl dispatch dpms off' },
    ]);
    expect(evaluateIdleListeners({ config: parsed })).toEqual({
      status: 'pass',
      timeoutSeconds: 300,
    });
  });

  it('does not parse commented-out or chained events on a single config line', () => {
    const content = `
timeout 120 true # timeout 300 hyprlock
timeout 120 true timeout 300 hyprlock
`;
    const parsed = parseSwayidleConfigFile(content);
    expect(evaluateIdleListeners({ config: parsed })).toEqual({
      status: 'no_lock_listener',
    });
  });
});

describe('resolveSwayidleConfig', () => {
  it('applies config file lock AFTER CLI arguments (matching upstream swayidle)', () => {
    const root = createTempDir();
    const configDir = path.join(root, '.config', 'swayidle');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(path.join(configDir, 'config'), `lock 'true'\n`);

    const resolved = resolveSwayidleConfig({
      cmdline: ['swayidle', '-w', 'lock', 'hyprlock', 'timeout', '300', 'loginctl lock-session'],
      env: { HOME: root, XDG_CONFIG_HOME: path.join(root, '.config') },
    });

    expect(evaluateIdleListeners({ config: resolved.parsed }).status).toBe('unrecognized_lock_cmd');
  });

  it('continues default lookup when an earlier candidate is unreadable', () => {
    const root = createTempDir();
    const xdgDir = path.join(root, 'xdg', 'swayidle');
    const homeDir = path.join(root, '.swayidle');
    mkdirSync(xdgDir, { recursive: true });
    mkdirSync(homeDir, { recursive: true });

    mkdirSync(path.join(xdgDir, 'config'));
    writeFileSync(path.join(homeDir, 'config'), `timeout 300 'hyprlock'\n`);

    const resolved = resolveSwayidleConfig({
      cmdline: ['swayidle'],
      env: { HOME: root, XDG_CONFIG_HOME: path.join(root, 'xdg') },
    });

    expect(resolved.configPath).toBe(path.join(homeDir, 'config'));
    expect(evaluateIdleListeners({ config: resolved.parsed })).toEqual({
      status: 'pass',
      timeoutSeconds: 300,
    });
  });

  it('returns explicitConfigError when -C points to a missing file', () => {
    const root = createTempDir();
    const resolved = resolveSwayidleConfig({
      cmdline: ['swayidle', '-C', 'missing.conf'],
      env: { HOME: root },
      cwd: root,
    });
    expect(resolved.explicitConfigError).toBe('ENOENT');
  });
});
