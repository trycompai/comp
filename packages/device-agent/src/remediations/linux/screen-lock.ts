import { execSync } from 'node:child_process';
import { isHyprlandSession } from '../../checks/linux/hyprland-screen-lock';
import { LINUX_MAX_IDLE_SECONDS } from '../../checks/linux/idle-evaluation';
import {
  isOmarchyInstalled,
  readOmarchyIdleStatus,
  readOmarchyLockStatus,
} from '../../checks/linux/omarchy-idle';
import type { RemediationInfo, RemediationResult, RemediationType } from '../../shared/types';
import {
  getInstructions,
  HYPRLAND_SCREEN_LOCK_INSTRUCTIONS,
  OMARCHY_MANUAL_SCREEN_LOCK_INSTRUCTIONS,
  OMARCHY_SCREEN_LOCK_INSTRUCTIONS,
} from '../instructions';
import type { ComplianceRemediation } from '../types';
import { remediateOmarchyIdle } from './omarchy-screen-lock';

export class LinuxScreenLockRemediation implements ComplianceRemediation {
  checkType = 'screen_lock' as const;

  getInfo(): RemediationInfo {
    if (!isHyprlandSession()) {
      const { description, steps } = getInstructions('linux', 'screen_lock');
      return {
        checkType: this.checkType,
        available: true,
        type: 'auto_fix',
        requiresAdmin: false,
        description,
        instructions: steps,
      };
    }

    const idleStatus = readOmarchyIdleStatus();
    const lockStatus = idleStatus ? readOmarchyLockStatus() : null;
    const canAutoFixOmarchy = Boolean(idleStatus && lockStatus?.passwordPam);

    const type: RemediationType = canAutoFixOmarchy ? 'auto_fix' : 'guide_only';
    const instructionSet = canAutoFixOmarchy
      ? OMARCHY_SCREEN_LOCK_INSTRUCTIONS
      : isOmarchyInstalled()
        ? OMARCHY_MANUAL_SCREEN_LOCK_INSTRUCTIONS
        : HYPRLAND_SCREEN_LOCK_INSTRUCTIONS;

    return {
      checkType: this.checkType,
      available: true,
      type,
      requiresAdmin: false,
      description: instructionSet.description,
      instructions: instructionSet.steps,
    };
  }

  async remediate(): Promise<RemediationResult> {
    if (isHyprlandSession()) {
      const idleStatus = readOmarchyIdleStatus();
      if (idleStatus) {
        return remediateOmarchyIdle({ initialIdleStatus: idleStatus });
      }

      return {
        checkType: this.checkType,
        success: false,
        message: isOmarchyInstalled()
          ? 'Omarchy idle service is not running. Start Omarchy shell or configure hypridle manually.'
          : 'Auto-fix is not available for vanilla Hyprland. Please configure hypridle or swayidle manually following the guide.',
      };
    }

    try {
      // Set idle delay to 15 minutes
      execSync(`gsettings set org.gnome.desktop.session idle-delay ${LINUX_MAX_IDLE_SECONDS}`, {
        encoding: 'utf-8',
        timeout: 10000,
      });

      // Enable screen lock
      execSync('gsettings set org.gnome.desktop.screensaver lock-enabled true', {
        encoding: 'utf-8',
        timeout: 10000,
      });

      // Set lock delay to 0 (immediately after screen saver)
      execSync('gsettings set org.gnome.desktop.screensaver lock-delay 0', {
        encoding: 'utf-8',
        timeout: 10000,
      });

      return {
        checkType: this.checkType,
        success: true,
        message: `Screen lock configured: ${LINUX_MAX_IDLE_SECONDS / 60}-minute timeout with immediate lock`,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);

      // gsettings not available (non-GNOME DE)
      if (errorMessage.includes('No such schema') || errorMessage.includes('not found')) {
        return {
          checkType: this.checkType,
          success: false,
          message:
            'Auto-fix is only available for GNOME and Omarchy desktops. Please configure screen lock manually in your desktop settings.',
        };
      }

      return {
        checkType: this.checkType,
        success: false,
        message: `Failed to configure screen lock: ${errorMessage}`,
      };
    }
  }
}
