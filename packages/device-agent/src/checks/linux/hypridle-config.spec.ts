import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { HYPRLAND_SCREEN_LOCK_INSTRUCTIONS } from '../../remediations/instructions';
import { parseHypridleConfig } from './hypridle-config';
import {
  extractHypridleConfigArg,
  loadHypridleConfig,
  resolveHypridleConfigPath,
} from './hypridle-paths';
import { evaluateIdleListeners } from './idle-evaluation';
import { useTempDir } from './test-fixtures';

const createTempDir = useTempDir('hypridle-test-');

describe('extractHypridleConfigArg', () => {
  it('accepts -c PATH and --config PATH, and ignores unsupported --config=PATH', () => {
    expect(extractHypridleConfigArg(['hypridle', '-c', '/etc/custom.conf'])).toBe(
      '/etc/custom.conf',
    );
    expect(extractHypridleConfigArg(['hypridle', '--config', '~/hypridle.conf'])).toBe(
      '~/hypridle.conf',
    );
    expect(extractHypridleConfigArg(['hypridle', '--config=/tmp/h.conf'])).toBeNull();
    expect(extractHypridleConfigArg(['hypridle'])).toBeNull();
  });
});

describe('resolveHypridleConfigPath', () => {
  it('resolves relative explicit -c paths against daemon cwd', () => {
    const result = resolveHypridleConfigPath({
      cmdline: ['hypridle', '-c', 'custom/hypridle.conf'],
      env: { HOME: '/home/alice' },
      cwd: '/srv/configs',
    });
    expect(result).toEqual({ configPath: '/srv/configs/custom/hypridle.conf', explicit: true });
  });

  it('checks XDG_CONFIG_HOME, then ~/.config, then XDG_CONFIG_DIRS', () => {
    const root = createTempDir();
    const xdgHome = path.join(root, 'xdg-home');
    const dotConfig = path.join(root, '.config');
    const xdgSys = path.join(root, 'xdg-sys');
    mkdirSync(path.join(xdgHome, 'hypr'), { recursive: true });
    mkdirSync(path.join(dotConfig, 'hypr'), { recursive: true });
    mkdirSync(path.join(xdgSys, 'hypr'), { recursive: true });

    const xdgHomeConf = path.join(xdgHome, 'hypr', 'hypridle.conf');
    const dotConfigConf = path.join(dotConfig, 'hypr', 'hypridle.conf');
    const sysConf = path.join(xdgSys, 'hypr', 'hypridle.conf');
    writeFileSync(xdgHomeConf, '');
    writeFileSync(dotConfigConf, '');
    writeFileSync(sysConf, '');

    const env = { HOME: root, XDG_CONFIG_HOME: xdgHome, XDG_CONFIG_DIRS: xdgSys };
    expect(resolveHypridleConfigPath({ cmdline: ['hypridle'], env })).toEqual({
      configPath: xdgHomeConf,
      explicit: false,
    });

    rmSync(xdgHomeConf);
    expect(resolveHypridleConfigPath({ cmdline: ['hypridle'], env })).toEqual({
      configPath: dotConfigConf,
      explicit: false,
    });

    rmSync(dotConfigConf);
    expect(resolveHypridleConfigPath({ cmdline: ['hypridle'], env })).toEqual({
      configPath: sysConf,
      explicit: false,
    });
  });
});

describe('parseHypridleConfig', () => {
  it('parses standard Hyprland and legacy Omarchy configs', () => {
    const conf = `
general {
    lock_cmd = pidof hyprlock || hyprlock
}
listener {
    timeout = 150
    on-timeout = brightnessctl -s set 10
}
listener {
    timeout = 300
    on-timeout = loginctl lock-session
}
`;
    const parsed = parseHypridleConfig(conf);
    expect(evaluateIdleListeners({ config: parsed })).toEqual({
      status: 'pass',
      timeoutSeconds: 300,
    });
  });

  it('handles $var expansion, colon syntax, escaped ##, and brace-on-next-line', () => {
    const conf = `
$lock = swaylock -f -c ##112233
general:lock_cmd = $lock

listener
{
    timeout = 600
    on-timeout = loginctl lock-session
}
`;
    const parsed = parseHypridleConfig(conf);
    expect(parsed.lockCmd).toBe('swaylock -f -c #112233');
    expect(evaluateIdleListeners({ config: parsed })).toEqual({
      status: 'pass',
      timeoutSeconds: 600,
    });
  });

  it('excludes conditional listeners using condition_cmd or # hyprlang if', () => {
    const condCmdConf = `
listener {
    timeout = 300
    condition_cmd = false
    on-timeout = hyprlock
}
`;
    expect(evaluateIdleListeners({ config: parseHypridleConfig(condCmdConf) })).toEqual({
      status: 'conditional_only',
    });

    const hyprlangIfConf = `
# hyprlang if NONEXISTENT
listener {
    timeout = 300
    on-timeout = hyprlock
}
# hyprlang endif
`;
    expect(evaluateIdleListeners({ config: parseHypridleConfig(hyprlangIfConf) })).toEqual({
      status: 'conditional_only',
    });
  });

  it('resolves source = ... includes with cycle protection', () => {
    const root = createTempDir();
    const mainConf = path.join(root, 'hypridle.conf');
    const extraConf = path.join(root, 'lock.conf');
    writeFileSync(
      mainConf,
      `source = ${extraConf}\ngeneral {\n  lock_cmd = pidof hyprlock || hyprlock\n}\n`,
    );
    writeFileSync(
      extraConf,
      `source = ${mainConf}\nlistener {\n  timeout = 420\n  on-timeout = loginctl lock-session\n}\n`,
    );

    const loaded = loadHypridleConfig({ configPath: mainConf, env: { HOME: root } });
    expect(loaded.sourceFiles).toHaveLength(2);
    expect(evaluateIdleListeners({ config: loaded.config })).toEqual({
      status: 'pass',
      timeoutSeconds: 420,
    });
  });

  it('accepts the exact Hypridle snippet shown in the guided instructions', () => {
    const guideSnippet = `${HYPRLAND_SCREEN_LOCK_INSTRUCTIONS.steps[2]}\n${HYPRLAND_SCREEN_LOCK_INSTRUCTIONS.steps[3]}`;
    const parsed = parseHypridleConfig(guideSnippet);
    expect(evaluateIdleListeners({ config: parsed })).toEqual({
      status: 'pass',
      timeoutSeconds: 900,
    });
  });
});
