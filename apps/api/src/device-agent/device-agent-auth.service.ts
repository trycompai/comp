import {
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { db, Prisma } from '@db';
import { auth } from '../auth/auth.server';
import { deviceAgentRedisClient } from './device-agent-kv';
import { createDeviceAgentSession } from './device-agent-session.helper';
import { verifierMatchesChallenge } from './device-auth-pkce';
import {
  registerWithSerial,
  registerWithoutSerial,
  removeDeviceWithoutFindings,
} from './device-registration.helpers';
import { RegisterDeviceDto } from './dto/register-device.dto';
import { CheckInDto } from './dto/check-in.dto';

interface StoredAuthCode {
  userId: string;
  state: string;
  codeChallenge?: string;
  createdAt: number;
}

interface StoredAuthConsent {
  userId: string;
  state: string;
  callbackPort: number;
  codeChallenge: string;
  createdAt: number;
}

const CHECK_TYPE_TO_FIELD: Record<string, string> = {
  disk_encryption: 'diskEncryptionEnabled',
  antivirus: 'antivirusEnabled',
  password_policy: 'passwordPolicySet',
  screen_lock: 'screenLockEnabled',
};

@Injectable()
export class DeviceAgentAuthService {
  private readonly logger = new Logger(DeviceAgentAuthService.name);

  /**
   * Records that the signed-in user confirmed a device sign-in on the portal.
   *
   * A code is a full login, so it is never issued on a credentialed request
   * alone: a page load or link visit must not be enough. The portal calls this
   * only from its explicit "Authorize" action, and `generateAuthCode` only
   * honours the single-use token it returns.
   */
  async recordAuthConsent({
    headers,
    state,
    callbackPort,
    codeChallenge,
  }: {
    headers: Headers;
    state: string;
    callbackPort: number;
    codeChallenge: string;
  }) {
    const userId = await this.requireSessionUserId(headers);
    const consentToken = randomBytes(32).toString('hex');

    await deviceAgentRedisClient.set(
      `device-auth-consent:${consentToken}`,
      { userId, state, callbackPort, codeChallenge, createdAt: Date.now() },
      { ex: 60 },
    );

    return { consent_token: consentToken };
  }

  async generateAuthCode({
    headers,
    consentToken,
  }: {
    headers: Headers;
    consentToken: string;
  }) {
    const userId = await this.requireSessionUserId(headers);
    const consent = await deviceAgentRedisClient.getdel<StoredAuthConsent>(
      `device-auth-consent:${consentToken}`,
    );

    if (!consent || consent.userId !== userId) {
      throw new ForbiddenException(
        'Device sign-in was not confirmed. Please try signing in again from the Comp AI agent.',
      );
    }

    const code = randomBytes(32).toString('hex');

    await deviceAgentRedisClient.set(
      `device-auth:${code}`,
      {
        userId,
        state: consent.state,
        codeChallenge: consent.codeChallenge,
        createdAt: Date.now(),
      },
      { ex: 120 },
    );

    // The portal redirects to these, so the code only goes to the flow the
    // user confirmed.
    return {
      code,
      state: consent.state,
      callback_port: consent.callbackPort,
    };
  }

  private async requireSessionUserId(headers: Headers): Promise<string> {
    const session = await auth.api.getSession({ headers });

    if (!session?.user) {
      throw new UnauthorizedException('No active session');
    }

    return session.user.id;
  }

  async exchangeCode({
    code,
    codeVerifier,
  }: {
    code: string;
    codeVerifier: string;
  }) {
    const stored = await deviceAgentRedisClient.getdel<StoredAuthCode>(
      `device-auth:${code}`,
    );

    // The code alone is not enough: only the agent that started the sign-in
    // holds the verifier. A code without a challenge came from an agent
    // released before this check and is refused.
    if (
      !stored ||
      !verifierMatchesChallenge({
        verifier: codeVerifier,
        challenge: stored.codeChallenge,
      })
    ) {
      throw new UnauthorizedException('Invalid or expired authorization code');
    }

    const session = await createDeviceAgentSession({ userId: stored.userId });

    return {
      session_token: session.token,
      user_id: stored.userId,
    };
  }

  async getMyOrganizations({ userId }: { userId: string }) {
    const memberships = await db.member.findMany({
      where: { userId, deactivated: false, isActive: true },
      include: {
        organization: {
          select: { id: true, name: true, slug: true },
        },
      },
    });

    const organizations = memberships.map((m) => ({
      organizationId: m.organization.id,
      organizationName: m.organization.name,
      organizationSlug: m.organization.slug,
      role: m.role,
    }));

    return { organizations };
  }

  async registerDevice({
    userId,
    sessionId,
    dto,
  }: {
    userId: string;
    sessionId: string;
    dto: RegisterDeviceDto;
  }) {
    const member = await db.member.findFirst({
      where: {
        userId,
        organizationId: dto.organizationId,
        deactivated: false,
        isActive: true,
      },
    });

    if (!member) {
      throw new ForbiddenException('Not a member of this organization');
    }

    const { device, created } = dto.serialNumber
      ? await registerWithSerial({ member, dto })
      : await registerWithoutSerial({ member, dto });

    // A deactivation that ran while this request was past the check above
    // would otherwise leave a freshly created row behind. A row that existed
    // before this call is left alone.
    const stillActive = await db.member.findFirst({
      where: {
        id: member.id,
        organizationId: dto.organizationId,
        deactivated: false,
        isActive: true,
      },
      select: { id: true },
    });

    if (!stillActive) {
      if (created) {
        await removeDeviceWithoutFindings({
          deviceId: device.id,
          organizationId: dto.organizationId,
        });
      }
      throw new ForbiddenException('Not a member of this organization');
    }

    if (device.agentSessionId && device.agentSessionId !== sessionId) {
      try {
        await db.session.delete({ where: { id: device.agentSessionId } });
      } catch (err) {
        if ((err as { code?: string }).code !== 'P2025') {
          this.logger.error(
            `Failed to delete stale agent session ${device.agentSessionId} for device ${device.id}: ${err}`,
          );
          throw err;
        }
      }
    }

    await db.device.update({
      where: { id: device.id },
      data: { agentSessionId: sessionId },
    });

    return { deviceId: device.id };
  }

  async checkIn({
    userId,
    sessionId,
    sessionDeviceAgent,
    dto,
  }: {
    userId: string;
    sessionId: string;
    sessionDeviceAgent: boolean;
    dto: CheckInDto;
  }) {
    const device = await db.device.findFirst({
      where: {
        id: dto.deviceId,
        member: { userId, deactivated: false, isActive: true },
      },
    });

    if (!device) {
      throw new NotFoundException('Device not found');
    }

    const checkFields: Record<string, boolean> = {
      diskEncryptionEnabled: device.diskEncryptionEnabled,
      antivirusEnabled: device.antivirusEnabled,
      passwordPolicySet: device.passwordPolicySet,
      screenLockEnabled: device.screenLockEnabled,
    };

    const checkDetails: Record<string, unknown> =
      (device.checkDetails as Record<string, unknown>) ?? {};

    for (const check of dto.checks) {
      const field = CHECK_TYPE_TO_FIELD[check.checkType];
      if (field) {
        checkFields[field] = check.passed;
      }
      checkDetails[check.checkType] = {
        ...check.details,
        passed: check.passed,
        checkedAt: check.checkedAt,
      };
    }

    const isCompliant =
      checkFields.diskEncryptionEnabled &&
      checkFields.antivirusEnabled &&
      checkFields.passwordPolicySet &&
      checkFields.screenLockEnabled;

    let upgradedSessionToken: string | undefined;
    let sessionIdToLink: string | undefined;

    if (!sessionDeviceAgent) {
      if (device.agentSessionId) {
        try {
          await db.session.delete({ where: { id: device.agentSessionId } });
        } catch (err) {
          if ((err as { code?: string }).code !== 'P2025') {
            this.logger.error(
              `Failed to delete stale agent session ${device.agentSessionId} for device ${device.id}: ${err}`,
            );
            throw err;
          }
        }
      }
      const upgraded = await createDeviceAgentSession({ userId });
      upgradedSessionToken = upgraded.token;
      sessionIdToLink = upgraded.sessionId;
    } else if (device.agentSessionId !== sessionId) {
      sessionIdToLink = sessionId;
    }

    await db.device.update({
      where: { id: dto.deviceId },
      data: {
        ...checkFields,
        checkDetails: checkDetails as Prisma.InputJsonValue,
        isCompliant,
        lastCheckIn: new Date(),
        // A check-in means the endpoint agent is actively managing this device,
        // so assert agent ownership. Heals a row that was imported by an
        // integration and adopted by the agent but left source='integration'
        // (which hid the compliant device as "Missing" in the People tab).
        source: 'agent',
        ...(dto.agentVersion ? { agentVersion: dto.agentVersion } : {}),
        ...(dto.osVersion ? { osVersion: dto.osVersion } : {}),
        ...(sessionIdToLink !== undefined ? { agentSessionId: sessionIdToLink } : {}),
      },
    });

    return {
      isCompliant,
      nextCheckIn: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      ...(upgradedSessionToken ? { upgradedSessionToken } : {}),
    };
  }

  async revokeAgentAccess({
    organizationId,
    deviceId,
  }: {
    organizationId: string;
    deviceId: string;
  }): Promise<void> {
    const device = await db.device.findFirst({
      where: { id: deviceId, organizationId },
      select: { id: true, agentSessionId: true },
    });

    if (!device) {
      throw new NotFoundException('Device not found');
    }

    if (!device.agentSessionId) {
      return;
    }

    try {
      await db.session.delete({ where: { id: device.agentSessionId } });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2025') {
        this.logger.error(
          `Failed to revoke agent session ${device.agentSessionId} for device ${device.id}: ${err}`,
        );
        throw err;
      }
    }
  }

  async getDeviceStatus({
    userId,
    deviceId,
    organizationId,
  }: {
    userId: string;
    deviceId?: string;
    organizationId?: string;
  }) {
    if (!deviceId) {
      const devices = await db.device.findMany({
        where: {
          member: { userId, deactivated: false, isActive: true },
          ...(organizationId ? { organizationId } : {}),
        },
        orderBy: { installedAt: 'desc' },
      });

      return { devices };
    }

    const device = await db.device.findFirst({
      where: {
        id: deviceId,
        member: { userId, deactivated: false, isActive: true },
      },
    });

    if (!device) {
      throw new NotFoundException('Device not found');
    }

    return { device };
  }
}
