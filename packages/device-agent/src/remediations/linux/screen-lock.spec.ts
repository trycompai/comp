import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  isHyprlandSession: vi.fn(),
  isOmarchyInstalled: vi.fn(),
  readOmarchyIdleStatus: vi.fn(),
  readOmarchyLockStatus: vi.fn(),
  remediateOmarchyIdle: vi.fn(),
  execSync: vi.fn(),
}));

vi.mock('../../checks/linux/hyprland-screen-lock', () => ({
  isHyprlandSession: (...args: unknown[]) => mocks.isHyprlandSession(...args),
}));

vi.mock('../../checks/linux/omarchy-idle', () => ({
  isOmarchyInstalled: (...args: unknown[]) => mocks.isOmarchyInstalled(...args),
  readOmarchyIdleStatus: (...args: unknown[]) => mocks.readOmarchyIdleStatus(...args),
  readOmarchyLockStatus: (...args: unknown[]) => mocks.readOmarchyLockStatus(...args),
}));

vi.mock('./omarchy-screen-lock', () => ({
  remediateOmarchyIdle: (...args: unknown[]) => mocks.remediateOmarchyIdle(...args),
}));

vi.mock('node:child_process', () => ({
  execSync: (...args: unknown[]) => mocks.execSync(...args),
}));

import { LinuxScreenLockRemediation } from './screen-lock';

beforeEach(() => {
  mocks.isHyprlandSession.mockReset().mockReturnValue(false);
  mocks.isOmarchyInstalled.mockReset().mockReturnValue(false);
  mocks.readOmarchyIdleStatus.mockReset().mockReturnValue(null);
  mocks.readOmarchyLockStatus.mockReset().mockReturnValue(null);
  mocks.remediateOmarchyIdle.mockReset();
  mocks.execSync.mockReset();
});

describe('LinuxScreenLockRemediation', () => {
  it('offers auto_fix on Omarchy when idle and PAM-capable lock services are active', async () => {
    const idleStatus = {
      lock: 1800,
      stayAwake: false,
      stayAwakeStateLoaded: true,
      screensaver: 150,
      appInhibited: false,
    };
    mocks.isHyprlandSession.mockReturnValue(true);
    mocks.readOmarchyIdleStatus.mockReturnValue(idleStatus);
    mocks.readOmarchyLockStatus.mockReturnValue({ locked: false, passwordPam: true });
    mocks.remediateOmarchyIdle.mockReturnValue({
      checkType: 'screen_lock',
      success: true,
      message: 'Omarchy screen lock configured: set idle.lock to 900 seconds',
    });

    const remediation = new LinuxScreenLockRemediation();
    const info = remediation.getInfo();
    expect(info.type).toBe('auto_fix');
    expect(info.description).toContain('Omarchy');

    const result = await remediation.remediate();
    expect(result.success).toBe(true);
    expect(mocks.remediateOmarchyIdle).toHaveBeenCalledWith({ initialIdleStatus: idleStatus });
    expect(mocks.execSync).not.toHaveBeenCalled();
  });

  it('uses manual-only Omarchy guide without Fix prompt when omarchy.lock is unavailable', () => {
    mocks.isHyprlandSession.mockReturnValue(true);
    mocks.isOmarchyInstalled.mockReturnValue(true);
    mocks.readOmarchyIdleStatus.mockReturnValue({
      lock: 300,
      stayAwake: false,
      stayAwakeStateLoaded: true,
      screensaver: 150,
      appInhibited: false,
    });
    mocks.readOmarchyLockStatus.mockReturnValue(null);

    const info = new LinuxScreenLockRemediation().getInfo();
    expect(info.type).toBe('guide_only');
    expect(info.instructions.join('\n')).not.toContain('Click "Fix"');
    expect(info.instructions.join('\n')).toContain('omarchy.lock');
  });

  it('returns guide_only on vanilla Hyprland and never calls GNOME gsettings', async () => {
    mocks.isHyprlandSession.mockReturnValue(true);
    mocks.readOmarchyIdleStatus.mockReturnValue(null);
    mocks.isOmarchyInstalled.mockReturnValue(false);

    const remediation = new LinuxScreenLockRemediation();
    const info = remediation.getInfo();
    expect(info.type).toBe('guide_only');
    expect(info.description).toContain('Hyprland');

    const result = await remediation.remediate();
    expect(result.success).toBe(false);
    expect(mocks.execSync).not.toHaveBeenCalled();
  });

  it('preserves GNOME gsettings auto_fix on non-Hyprland sessions', async () => {
    mocks.isHyprlandSession.mockReturnValue(false);
    mocks.execSync.mockReturnValue('');

    const remediation = new LinuxScreenLockRemediation();
    expect(remediation.getInfo().type).toBe('auto_fix');

    const result = await remediation.remediate();
    expect(result.success).toBe(true);
    expect(mocks.execSync).toHaveBeenCalledTimes(3);
  });
});
