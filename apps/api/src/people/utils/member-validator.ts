import { NotFoundException, BadRequestException } from '@nestjs/common';
import { db } from '@db';
import { emailEqualsInsensitive } from '../../utils/email-match';

/** Why a directory sync did not add someone who belongs to another organization. */
export const OTHER_ORGANIZATION_SKIP_REASON =
  'Belongs to another organization. Invite them from People so they can accept.';

export class MemberValidator {
  /**
   * Validates that an organization exists
   */
  static async validateOrganization(organizationId: string): Promise<void> {
    const organization = await db.organization.findUnique({
      where: { id: organizationId },
      select: { id: true, name: true },
    });

    if (!organization) {
      throw new NotFoundException(
        `Organization with ID ${organizationId} not found`,
      );
    }
  }

  /**
   * Validates that a user exists and returns user data
   */
  static async validateUser(
    userId: string,
  ): Promise<{ id: string; name: string; email: string }> {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, email: true },
    });

    if (!user) {
      throw new NotFoundException(`User with ID ${userId} not found`);
    }

    return user;
  }

  /**
   * Validates that a member exists in an organization.
   *
   * Deactivated members are intentionally included. This check guards the
   * member-update path, and reactivating a deactivated member (the status
   * dropdown sends PATCH { isActive: true }) must be able to find them and
   * read the roles that reinstatement hands back.
   * Organization scoping is preserved.
   */
  static async validateMemberExists(
    memberId: string,
    organizationId: string,
  ): Promise<{
    id: string;
    userId: string;
    role: string;
    isActive: boolean;
    deactivated: boolean;
  }> {
    const member = await db.member.findFirst({
      where: {
        id: memberId,
        organizationId,
      },
      select: {
        id: true,
        userId: true,
        role: true,
        isActive: true,
        deactivated: true,
      },
    });

    if (!member) {
      throw new NotFoundException(
        `Member with ID ${memberId} not found in organization ${organizationId}`,
      );
    }

    return member;
  }

  /**
   * Validates that a user is not already a member of an organization
   */
  static async validateUserNotMember(
    userId: string,
    organizationId: string,
    excludeMemberId?: string,
  ): Promise<void> {
    const whereClause: any = {
      userId,
      organizationId,
      deactivated: false,
    };

    if (excludeMemberId) {
      whereClause.id = { not: excludeMemberId };
    }

    const existingMember = await db.member.findFirst({
      where: whereClause,
    });

    if (existingMember) {
      const user = await this.validateUser(userId);
      throw new BadRequestException(
        `User ${user.email} is already a member of this organization`,
      );
    }
  }

  /**
   * A membership alone sends the user's device-agent data here and can make
   * this their default workspace, so someone active elsewhere joins only by
   * accepting an invitation.
   */
  static async validateUserNotInOtherOrganization(
    userId: string,
    organizationId: string,
  ): Promise<void> {
    if (await this.belongsToOtherOrganization(userId, organizationId)) {
      throw new BadRequestException(
        'This user belongs to another organization and must accept an invitation to join this one. Invite them by email with POST /v1/people/invite instead.',
      );
    }
  }

  /**
   * Whether the user is an active member of another organization and has no
   * membership row here. A membership row here (for example a removed member
   * being re-added) already carries their consent.
   */
  static async belongsToOtherOrganization(
    userId: string,
    organizationId: string,
  ): Promise<boolean> {
    const otherMembership = await db.member.findFirst({
      where: {
        userId,
        organizationId: { not: organizationId },
        isActive: true,
        deactivated: false,
        user: { members: { none: { organizationId } } },
      },
      select: { id: true },
    });
    return otherMembership !== null;
  }

  /**
   * As belongsToOtherOrganization, for an invitee known only by email. An
   * insensitive `equals` is an ILIKE on Postgres; the escaped filter only
   * collects candidates, and the exact comparison decides.
   */
  static async emailBelongsToOtherOrganization(
    email: string,
    organizationId: string,
  ): Promise<boolean> {
    const target = email.toLowerCase();
    const candidates = await db.user.findMany({
      where: { email: emailEqualsInsensitive(email) },
      select: { id: true, email: true },
    });
    for (const user of candidates) {
      if (user.email.toLowerCase() !== target) continue;
      if (await this.belongsToOtherOrganization(user.id, organizationId)) {
        return true;
      }
    }
    return false;
  }
}
