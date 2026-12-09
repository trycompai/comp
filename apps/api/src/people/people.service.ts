import {
  Injectable,
  NotFoundException,
  Logger,
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { db, Prisma } from '@db';
import { FleetService } from '../lib/fleet.service';
import { BUILT_IN_ROLE_PERMISSIONS } from '@trycompai/auth';
import type { PeopleResponseDto } from './dto/people-responses.dto';
import type { CreatePeopleDto } from './dto/create-people.dto';
import type { UpdatePeopleDto } from './dto/update-people.dto';
import type { BulkCreatePeopleDto } from './dto/bulk-create-people.dto';
import { MemberValidator } from './utils/member-validator';
import { MemberQueries } from './utils/member-queries';
import {
  authorizeRoleChange,
  authorizeRoleRestoration,
  type MemberActor,
} from './utils/role-authorization';
import { authorizeMemberCreation } from './utils/member-creation-authorization';
import { revokeMemberSessions } from './utils/revoke-member-sessions';
import { authorizeMemberNameChange } from './utils/member-name-change';
import type { AuthContext } from '../auth/types';
import {
  notifyLoginEmailChanged,
  validateLoginEmailChange,
  type LoginEmailChange,
} from './utils/login-email-change';
import {
  collectAssignedItems,
  clearAssignments,
  removeMemberFromOrgChart,
  notifyOwnerOfUnassignedItems,
} from './utils/member-deactivation';
import { checkAutoCompletePhases } from '../frameworks/frameworks-timeline.helper';
import { cancelRemovedMemberInvitations } from './utils/cancel-removed-member-invitations';
import { TimelinesService } from '../timelines/timelines.service';

@Injectable()
export class PeopleService {
  private readonly logger = new Logger(PeopleService.name);

  constructor(
    private readonly fleetService: FleetService,
    private readonly timelinesService: TimelinesService,
  ) {}

  async findAllByOrganization(
    organizationId: string,
    includeDeactivated?: boolean,
    filters?: {
      onboardAfter?: Date;
      onboardBefore?: Date;
      offboardAfter?: Date;
      offboardBefore?: Date;
    },
  ): Promise<PeopleResponseDto[]> {
    try {
      await MemberValidator.validateOrganization(organizationId);
      const members = await MemberQueries.findAllByOrganization(
        organizationId,
        includeDeactivated,
        filters,
      );

      this.logger.log(
        `Retrieved ${members.length} members for organization ${organizationId}`,
      );
      return members;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(
        `Failed to retrieve members for organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to retrieve members: ${error.message}`);
    }
  }

  async findMentionableMembers(
    organizationId: string,
    resource: string,
  ): Promise<PeopleResponseDto[]> {
    const members = await MemberQueries.findAllByOrganization(
      organizationId,
      false,
    );

    // Collect all unique role names across members
    const allRoleNames = new Set<string>();
    for (const member of members) {
      const roles = member.role
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean);
      for (const role of roles) {
        allRoleNames.add(role);
      }
    }

    // Batch-resolve permissions: built-in from constants, custom from DB
    const builtInRoleNames = [...allRoleNames].filter(
      (name) => BUILT_IN_ROLE_PERMISSIONS[name] !== undefined,
    );
    const customRoleNames = [...allRoleNames].filter(
      (name) => BUILT_IN_ROLE_PERMISSIONS[name] === undefined,
    );

    // Build permission map for all roles
    const permissionMap = new Map<string, Record<string, string[]>>();
    for (const name of builtInRoleNames) {
      permissionMap.set(name, BUILT_IN_ROLE_PERMISSIONS[name]);
    }

    // Batch-fetch custom role permissions in one query
    if (customRoleNames.length > 0) {
      const customRoles = await db.organizationRole.findMany({
        where: { organizationId, name: { in: customRoleNames } },
      });
      for (const role of customRoles) {
        const perms =
          typeof role.permissions === 'string'
            ? (JSON.parse(role.permissions) as Record<string, string[]>)
            : (role.permissions as Record<string, string[]>);
        permissionMap.set(role.name, perms);
      }
    }

    // Filter members whose combined permissions include the required permission
    return members.filter((member) => {
      const roles = member.role
        .split(',')
        .map((r) => r.trim())
        .filter(Boolean);
      for (const role of roles) {
        const perms = permissionMap.get(role);
        if (perms && perms[resource]?.includes('read')) {
          return true;
        }
      }
      return false;
    });
  }

  async findById(
    memberId: string,
    organizationId: string,
  ): Promise<PeopleResponseDto> {
    try {
      await MemberValidator.validateOrganization(organizationId);
      const member = await MemberQueries.findByIdInOrganization(
        memberId,
        organizationId,
      );

      if (!member) {
        throw new NotFoundException(
          `Member with ID ${memberId} not found in organization ${organizationId}`,
        );
      }

      this.logger.log(`Retrieved member: ${member.user.name} (${memberId})`);
      return member;
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(
        `Failed to retrieve member ${memberId} in organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to retrieve member: ${error.message}`);
    }
  }

  async create({
    organizationId,
    createData,
    authContext,
  }: {
    organizationId: string;
    createData: CreatePeopleDto;
    authContext: AuthContext;
  }): Promise<PeopleResponseDto> {
    await authorizeMemberCreation({
      organizationId,
      roles: [createData.role],
      authContext,
    });
    try {
      await MemberValidator.validateOrganization(organizationId);
      await MemberValidator.validateUser(createData.userId);
      await MemberValidator.validateUserNotMember(
        createData.userId,
        organizationId,
      );
      await MemberValidator.validateUserNotInOtherOrganization(
        createData.userId,
        organizationId,
      );

      const member = await MemberQueries.createMember(
        organizationId,
        createData,
      );

      this.logger.log(
        `Created member: ${member.user.name} (${member.id}) for organization ${organizationId}`,
      );

      // Check timeline auto-completion after member creation (people metrics may change)
      checkAutoCompletePhases({
        organizationId,
        timelinesService: this.timelinesService,
      }).catch((err) => {
        this.logger.warn('timeline auto-complete check failed', err);
      });

      return member;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      this.logger.error(
        `Failed to create member for organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to create member: ${error.message}`);
    }
  }

  async bulkCreate({
    organizationId,
    bulkCreateData,
    authContext,
  }: {
    organizationId: string;
    bulkCreateData: BulkCreatePeopleDto;
    authContext: AuthContext;
  }): Promise<{
    created: PeopleResponseDto[];
    errors: Array<{ index: number; userId: string; error: string }>;
    summary: { total: number; successful: number; failed: number };
  }> {
    await authorizeMemberCreation({
      organizationId,
      roles: bulkCreateData.members.map((member) => member.role),
      authContext,
    });
    try {
      await MemberValidator.validateOrganization(organizationId);

      const created: PeopleResponseDto[] = [];
      const errors: Array<{ index: number; userId: string; error: string }> =
        [];

      // Process each member in the bulk request
      // Validate all users and membership status first, collecting errors
      const validMembers: CreatePeopleDto[] = [];
      for (let i = 0; i < bulkCreateData.members.length; i++) {
        const memberData = bulkCreateData.members[i];
        try {
          await MemberValidator.validateUser(memberData.userId);
          await MemberValidator.validateUserNotMember(
            memberData.userId,
            organizationId,
          );
          await MemberValidator.validateUserNotInOtherOrganization(
            memberData.userId,
            organizationId,
          );
          validMembers.push(memberData);
        } catch (error) {
          errors.push({
            index: i,
            userId: memberData.userId,
            error: error.message || 'Unknown error occurred',
          });
          this.logger.error(
            `Failed to validate member at index ${i} (userId: ${memberData.userId}):`,
            error,
          );
        }
      }

      // Bulk insert valid members using createMany
      if (validMembers.length > 0) {
        const createdMembers = await MemberQueries.bulkCreateMembers(
          organizationId,
          validMembers,
        );

        created.push(...createdMembers);
        createdMembers.forEach((member) => {
          this.logger.log(
            `Created member: ${member.user.name} (${member.id}) for organization ${organizationId}`,
          );
        });
      }

      const summary = {
        total: bulkCreateData.members.length,
        successful: created.length,
        failed: errors.length,
      };

      this.logger.log(
        `Bulk create completed for organization ${organizationId}: ${summary.successful}/${summary.total} successful`,
      );

      // Check timeline auto-completion after bulk member creation
      if (created.length > 0) {
        checkAutoCompletePhases({
          organizationId,
          timelinesService: this.timelinesService,
        }).catch((err) => {
          this.logger.warn('timeline auto-complete check failed', err);
        });
      }

      return { created, errors, summary };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      this.logger.error(
        `Failed to bulk create members for organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to bulk create members: ${error.message}`);
    }
  }

  async updateById(
    memberId: string,
    organizationId: string,
    updateData: UpdatePeopleDto,
    caller?: MemberActor,
  ): Promise<PeopleResponseDto> {
    try {
      await MemberValidator.validateOrganization(organizationId);
      const existingMember = await MemberValidator.validateMemberExists(
        memberId,
        organizationId,
      );
      const callerUserId = caller?.userId;

      if (updateData.role !== undefined) {
        if (!callerUserId) {
          throw new ForbiddenException(
            'Role changes require an authenticated session caller',
          );
        }
        await authorizeRoleChange({
          callerUserId,
          organizationId,
          targetMember: existingMember,
          newRole: updateData.role,
        });
      }

      // Reinstatement is a role grant: the dormant row keeps its roles and
      // isActive:true hands them back, so the same ceiling applies.
      const isReinstatement =
        updateData.isActive === true &&
        (existingMember.isActive !== true ||
          existingMember.deactivated === true);
      if (isReinstatement) {
        await authorizeRoleRestoration({
          organizationId,
          targetMember: existingMember,
          actor: caller,
        });
      }

      const becomingInactive =
        updateData.isActive === false &&
        existingMember.isActive === true &&
        existingMember.deactivated !== true;
      const reassigningUser =
        !!updateData.userId && updateData.userId !== existingMember.userId;
      if (becomingInactive && reassigningUser) {
        // The invitations canceled below are the CURRENT user's.
        throw new BadRequestException(
          'Cannot change userId and deactivate the member in the same request',
        );
      }

      // If userId is being updated, validate the new user
      if (updateData.userId && updateData.userId !== existingMember.userId) {
        await MemberValidator.validateUser(updateData.userId);
        await MemberValidator.validateUserNotMember(
          updateData.userId,
          organizationId,
          memberId,
        );
        await MemberValidator.validateUserNotInOtherOrganization(
          updateData.userId,
          organizationId,
        );
      }

      // User.name is global: refuse for accounts used outside this org.
      if (updateData.name !== undefined) {
        await authorizeMemberNameChange({
          organizationId,
          targetMember: existingMember,
          actor: caller,
        });
      }

      // Changing the email here changes the LOGIN email (User.email, global),
      // so it needs uniqueness + cross-org guards before the raw write.
      let emailChange: LoginEmailChange | null = null;
      if (updateData.email !== undefined) {
        if (updateData.userId && updateData.userId !== existingMember.userId) {
          // The email write targets the member's CURRENT user, so combining it
          // with a userId reassignment would rename the wrong account.
          throw new BadRequestException(
            'Cannot change userId and email in the same request',
          );
        }
        emailChange = await validateLoginEmailChange({
          userId: existingMember.userId,
          organizationId,
          requestedEmail: updateData.email,
        });
        if (emailChange) {
          updateData.email = emailChange.newEmail;
        } else {
          delete updateData.email;
          if (Object.keys(updateData).length === 0) {
            // No-op: return the member without writing. Unlike findById, this
            // must include deactivated members — the update path accepts them.
            const member = await MemberQueries.findByIdInOrganization(
              memberId,
              organizationId,
              { includeDeactivated: true },
            );
            if (!member) {
              throw new NotFoundException(
                `Member with ID ${memberId} not found in organization ${organizationId}`,
              );
            }
            return member;
          }
        }
      }

      // A pending invitation to or from an Inactive member would reactivate
      // them. Cancel before the flag write (a failure leaves them Active, so a
      // retry resends isActive:false) and again after it.
      const cancelDeactivatedInvitations = async () => {
        if (!becomingInactive) return;
        const user = await db.user.findUnique({
          where: { id: existingMember.userId },
          select: { email: true },
        });
        const emails = [user?.email ?? '', emailChange?.newEmail ?? ''];
        for (const email of emails.filter(Boolean)) {
          await cancelRemovedMemberInvitations({
            organizationId,
            userId: existingMember.userId,
            email,
          });
        }
      };
      await cancelDeactivatedInvitations();

      const updatedMember = await MemberQueries.updateMember(
        memberId,
        organizationId,
        updateData,
      );
      await cancelDeactivatedInvitations();

      if (emailChange) {
        // Fire-and-forget: notification latency/failure must not block the
        // update response. notifyLoginEmailChanged handles its own errors.
        void notifyLoginEmailChanged({
          organizationId,
          change: emailChange,
          logger: this.logger,
        });
      }

      this.logger.log(
        `Updated member: ${updatedMember.user.name} (${memberId})`,
      );
      return updatedMember;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException ||
        error instanceof ForbiddenException ||
        error instanceof ConflictException
      ) {
        throw error;
      }
      // A concurrent email change can slip past the preflight uniqueness
      // check; translate the unique-constraint violation to the same 409.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'That email is already used by another account',
        );
      }
      this.logger.error(
        `Failed to update member ${memberId} in organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to update member: ${error.message}`);
    }
  }

  async deleteById(
    memberId: string,
    organizationId: string,
    callerUserId?: string,
    options?: { skipOffboarding?: boolean },
  ): Promise<{
    success: boolean;
    deletedMember: { id: string; name: string; email: string };
  }> {
    await MemberValidator.validateOrganization(organizationId);

    const member = await db.member.findFirst({
      where: { id: memberId, organizationId },
      include: { user: true },
    });

    if (!member) {
      throw new NotFoundException(
        `Member with ID ${memberId} not found in organization ${organizationId}`,
      );
    }

    if (callerUserId && member.user.id === callerUserId) {
      throw new ForbiddenException('You cannot remove yourself');
    }

    if (member.role.includes('owner')) {
      throw new ForbiddenException('Cannot remove the organization owner');
    }

    if (member.user.role === 'admin') {
      throw new ForbiddenException('Cannot remove a platform admin');
    }

    // Before any write: if this fails the member is untouched and a retry
    // redoes the whole removal.
    const removedIdentity = {
      organizationId,
      userId: member.userId,
      email: member.user.email,
    };
    await cancelRemovedMemberInvitations(removedIdentity);

    const skipOffboarding = options?.skipOffboarding === true;

    const unassignedItems = skipOffboarding
      ? []
      : await collectAssignedItems({ memberId, organizationId });

    await clearAssignments({ memberId, organizationId });
    await removeMemberFromOrgChart({ organizationId, memberId });

    await db.member.update({
      where: { id: memberId, organizationId },
      data: {
        deactivated: true,
        isActive: false,
        ...(skipOffboarding
          ? { offboardDate: null }
          : { offboardDate: member.offboardDate ?? new Date() }),
      },
    });

    // Direct DB session deletion is correct here — the API server IS the auth server,
    // and better-auth's own revokeUserSessions internally calls the same deleteSessions operation.
    // The admin endpoint wrapper requires an authenticated admin session context we don't have.
    await revokeMemberSessions({ userId: member.userId, organizationId });
    // Again after the flag write, for one created in between.
    await cancelRemovedMemberInvitations(removedIdentity);

    if (member.fleetDmLabelId) {
      try {
        await this.fleetService.removeHostsByLabel({
          fleetDmLabelId: member.fleetDmLabelId,
          ownerId: member.id,
        });
      } catch (fleetError) {
        this.logger.error('Failed to remove Fleet hosts:', fleetError);
      }
    }

    if (!skipOffboarding) {
      await notifyOwnerOfUnassignedItems({
        organizationId,
        removedMemberName: member.user.name || member.user.email || 'Member',
        unassignedItems,
      });
    }

    this.logger.log(
      `Deactivated member: ${member.user.name} (${memberId}) from organization ${organizationId}`,
    );

    // Check timeline auto-completion after member deactivation (people metrics may change)
    checkAutoCompletePhases({
      organizationId,
      timelinesService: this.timelinesService,
    }).catch((err) => {
      this.logger.warn('timeline auto-complete check failed', err);
    });

    return {
      success: true,
      deletedMember: {
        id: member.id,
        name: member.user.name,
        email: member.user.email,
      },
    };
  }

  async reactivateById({
    memberId,
    organizationId,
    actor,
  }: {
    memberId: string;
    organizationId: string;
    actor?: MemberActor;
  }): Promise<PeopleResponseDto> {
    const member = await MemberQueries.findByIdInOrganization(
      memberId,
      organizationId,
    );

    if (member && member.isActive) {
      throw new BadRequestException('Member is already active');
    }

    // Look for inactive or deactivated member
    const inactiveMember = await db.member.findFirst({
      where: { id: memberId, organizationId },
    });

    if (!inactiveMember) {
      throw new NotFoundException(
        `Member with ID ${memberId} not found in organization ${organizationId}`,
      );
    }

    // `inactiveMember` holds the full row, including the roles this
    // reinstatement hands back.
    await authorizeRoleRestoration({
      organizationId,
      targetMember: inactiveMember,
      actor,
    });

    const reactivatedMember = await db.member.update({
      where: { id: memberId, organizationId },
      data: { deactivated: false, isActive: true },
      select: MemberQueries.MEMBER_SELECT,
    });

    // Check timeline auto-completion after member reactivation (people metrics may change)
    checkAutoCompletePhases({
      organizationId,
      timelinesService: this.timelinesService,
    }).catch((err) => {
      this.logger.warn('timeline auto-complete check failed', err);
    });

    return reactivatedMember;
  }

  async unlinkDevice(
    memberId: string,
    organizationId: string,
  ): Promise<PeopleResponseDto> {
    try {
      await MemberValidator.validateOrganization(organizationId);
      const existingMember = await MemberQueries.findByIdInOrganization(
        memberId,
        organizationId,
      );

      if (!existingMember) {
        throw new NotFoundException(
          `Member with ID ${memberId} not found in organization ${organizationId}`,
        );
      }

      // Remove hosts from FleetDM before unlinking the device
      if (existingMember.fleetDmLabelId) {
        try {
          const removalResult = await this.fleetService.removeHostsByLabel({
            fleetDmLabelId: existingMember.fleetDmLabelId,
            ownerId: memberId,
          });
          this.logger.log(
            `Removed ${removalResult.deletedCount} host(s) from FleetDM for label ${existingMember.fleetDmLabelId}`,
          );
          if (removalResult.failedCount > 0) {
            this.logger.warn(
              `Failed to remove ${removalResult.failedCount} host(s) from FleetDM`,
            );
          }
        } catch (fleetError) {
          // Log FleetDM error but don't fail the entire operation
          this.logger.error(
            `Failed to remove hosts from FleetDM for label ${existingMember.fleetDmLabelId}:`,
            fleetError,
          );
          // Continue with unlinking the device even if FleetDM removal fails
        }
      }

      // Also delete device-agent Device records for this member
      try {
        const deleteResult = await db.device.deleteMany({
          where: {
            memberId,
            organizationId,
          },
        });
        if (deleteResult.count > 0) {
          this.logger.log(
            `Deleted ${deleteResult.count} device-agent device(s) for member ${memberId} in org ${organizationId}`,
          );
        }
      } catch (deviceError) {
        // Log but don't fail the operation
        this.logger.error(
          `Failed to delete device-agent devices for member ${memberId}:`,
          deviceError,
        );
      }

      const updatedMember = await MemberQueries.unlinkDevice(
        memberId,
        organizationId,
      );

      this.logger.log(
        `Unlinked device for member: ${updatedMember.user.name} (${memberId})`,
      );
      return updatedMember;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      this.logger.error(
        `Failed to unlink device for member ${memberId} in organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to unlink device: ${error.message}`);
    }
  }

  async removeHostById(
    memberId: string,
    organizationId: string,
    hostId: number,
  ): Promise<{ success: true }> {
    try {
      await MemberValidator.validateOrganization(organizationId);
      const member = await MemberQueries.findByIdInOrganization(
        memberId,
        organizationId,
      );

      if (!member) {
        throw new NotFoundException(
          `Member with ID ${memberId} not found in organization ${organizationId}`,
        );
      }

      if (!member.fleetDmLabelId) {
        throw new BadRequestException(
          `Member ${memberId} has no Fleet label; cannot remove host`,
        );
      }

      const labelHosts = await this.fleetService.getHostsByLabel({
        labelId: member.fleetDmLabelId,
        ownerId: memberId,
      });
      const hostIds = (labelHosts?.hosts ?? []).map(
        (host: { id: number }) => host.id,
      );
      if (!hostIds.includes(hostId)) {
        throw new NotFoundException(
          `Host ${hostId} not found for member ${memberId} in organization ${organizationId}`,
        );
      }

      await this.fleetService.removeHostById(hostId);

      this.logger.log(
        `Removed host ${hostId} from FleetDM for member ${memberId} in organization ${organizationId}`,
      );
      return { success: true };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      this.logger.error(
        `Failed to remove host ${hostId} for member ${memberId} in organization ${organizationId}:`,
        error,
      );
      throw new Error(`Failed to remove host: ${error.message}`);
    }
  }

  async getDevices(organizationId: string) {
    return db.device.findMany({
      where: { organizationId },
      include: { member: { include: { user: true } } },
      orderBy: { installedAt: 'desc' },
    });
  }

  async getTestStatsByAssignee(organizationId: string) {
    const tasks = await db.task.findMany({
      where: { organizationId },
      select: { assigneeId: true, status: true },
    });
    const stats = new Map<string, { total: number; done: number }>();
    for (const task of tasks) {
      if (!task.assigneeId) continue;
      const existing = stats.get(task.assigneeId) || { total: 0, done: 0 };
      existing.total++;
      if (task.status === 'done') existing.done++;
      stats.set(task.assigneeId, existing);
    }
    return Object.fromEntries(stats);
  }

  async getTrainingVideos(memberId: string, organizationId: string) {
    const member = await db.member.findFirst({
      where: { id: memberId, organizationId },
    });
    if (!member) throw new NotFoundException('Member not found');
    return db.employeeTrainingVideoCompletion.findMany({
      where: { memberId },
      orderBy: { completedAt: 'desc' },
    });
  }

  async getFleetCompliance(memberId: string, organizationId: string) {
    const member = await db.member.findFirst({
      where: { id: memberId, organizationId },
      select: { id: true, userId: true, fleetDmLabelId: true },
    });
    if (!member) throw new NotFoundException('Member not found');
    if (!member.fleetDmLabelId) return { hosts: [], policyResults: [] };

    const [hosts, policyResults] = await Promise.all([
      this.fleetService
        .getHostsByLabel({ labelId: member.fleetDmLabelId, ownerId: member.id })
        .then((r) => r?.hosts ?? []),
      db.fleetPolicyResult.findMany({
        where: { userId: member.userId, organizationId },
      }),
    ]);
    return { hosts, policyResults };
  }

  async getEmailPreferences(
    userId: string,
    userEmail: string,
    organizationId: string,
  ) {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: {
        emailPreferences: true,
        emailNotificationsUnsubscribed: true,
      },
    });
    if (!user) throw new NotFoundException('User not found');
    return {
      email: userEmail,
      preferences: user.emailPreferences ?? {},
      unsubscribed: user.emailNotificationsUnsubscribed ?? false,
    };
  }

  async updateEmailPreferences(
    userId: string,
    preferences: Record<string, boolean>,
  ) {
    const allUnsubscribed = Object.values(preferences).every(
      (v) => v === false,
    );
    await db.user.update({
      where: { id: userId },
      data: {
        emailPreferences: preferences,
        emailNotificationsUnsubscribed: allUnsubscribed,
      },
    });
    return { success: true };
  }
}
