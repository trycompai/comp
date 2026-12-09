import { Logger } from '@nestjs/common';
import { db, Prisma } from '@db';
import { emailEqualsInsensitive } from '../../utils/email-match';

type DbClient = Prisma.TransactionClient | typeof db;

const logger = new Logger('CancelRemovedMemberInvitations');

/**
 * Cancel, in one organization, every PENDING invitation that could bring a
 * removed member back: the ones addressed to them, and the ones they sent.
 * Redeeming either reactivates the membership, so a removal is not complete
 * while one is open.
 *
 * Only `pending` rows change, so accepted/rejected history is kept. Errors are
 * logged and rethrown: swallowing one would report a removal as complete while
 * leaving the way back in open.
 *
 * @returns how many invitations were canceled.
 */
export async function cancelRemovedMemberInvitations({
  organizationId,
  userId,
  email,
  client = db,
}: {
  organizationId: string;
  userId: string;
  email: string;
  client?: DbClient;
}): Promise<number> {
  // Prisma reads `{ inviterId: undefined }` as no filter, so a clause built
  // from a missing value would match every pending invitation in the org.
  const issuedToOrBy: Prisma.InvitationWhereInput[] = [];
  if (email) {
    issuedToOrBy.push({ email: emailEqualsInsensitive(email) });
  }
  if (userId) {
    issuedToOrBy.push({ inviterId: userId });
  }
  if (issuedToOrBy.length === 0) {
    throw new Error(
      `Cannot cancel invitations for a removed member of organization ${organizationId} without their userId or email`,
    );
  }

  try {
    // An insensitive `equals` is an ILIKE on Postgres; the escaped filter only
    // collects candidates, and the exact comparison below decides which rows
    // are written.
    const candidates = await client.invitation.findMany({
      where: { organizationId, status: 'pending', OR: issuedToOrBy },
      select: { id: true, email: true, inviterId: true },
    });
    const target = email ? email.toLowerCase() : null;
    const ids = candidates
      .filter(
        (invitation) =>
          (!!userId && invitation.inviterId === userId) ||
          (target !== null && invitation.email.toLowerCase() === target),
      )
      .map((invitation) => invitation.id);
    if (ids.length === 0) return 0;

    const { count } = await client.invitation.updateMany({
      where: { id: { in: ids }, organizationId, status: 'pending' },
      data: { status: 'canceled' },
    });
    if (count > 0) {
      logger.log(
        `Canceled ${count} pending invitation(s) to or from removed user ${userId} in organization ${organizationId}`,
      );
    }
    return count;
  } catch (error) {
    logger.error(
      `Failed to cancel pending invitations to or from removed user ${userId} in organization ${organizationId}`,
      error instanceof Error ? error.stack : String(error),
    );
    throw error;
  }
}

/**
 * Run a member's deactivation write between two cancellation passes. The first
 * pass runs before the write, so if it fails the member stays active and the
 * next run (a directory sync only revisits active members) retries the whole
 * thing. The second catches an invitation the member created in between; after
 * the write they can no longer create one.
 */
export async function deactivateAndCancelInvitations({
  organizationId,
  userId,
  email,
  deactivate,
}: {
  organizationId: string;
  userId: string;
  email: string;
  deactivate: () => Promise<unknown>;
}): Promise<void> {
  const identity = { organizationId, userId, email };
  await cancelRemovedMemberInvitations(identity);
  await deactivate();
  await cancelRemovedMemberInvitations(identity);
}

/**
 * Cancel the pending invitations for the same address in the same
 * organization that were created before the kept one, so only the newest link
 * works. Two concurrent invites then never cancel each other: the older one
 * may be canceled, the newest never is.
 */
export async function supersedePendingInvitations({
  organizationId,
  email,
  keepInvitationId,
  keepCreatedAt,
}: {
  organizationId: string;
  email: string;
  keepInvitationId: string;
  keepCreatedAt: Date;
}): Promise<number> {
  if (!email) return 0;
  const candidates = await db.invitation.findMany({
    where: {
      organizationId,
      status: 'pending',
      email: emailEqualsInsensitive(email),
      id: { not: keepInvitationId },
      createdAt: { lt: keepCreatedAt },
    },
    select: { id: true, email: true },
  });
  const target = email.toLowerCase();
  const ids = candidates
    .filter((invitation) => invitation.email.toLowerCase() === target)
    .map((invitation) => invitation.id);
  if (ids.length === 0) return 0;

  const { count } = await db.invitation.updateMany({
    where: {
      id: { in: ids },
      organizationId,
      status: 'pending',
      createdAt: { lt: keepCreatedAt },
    },
    data: { status: 'canceled' },
  });
  return count;
}
