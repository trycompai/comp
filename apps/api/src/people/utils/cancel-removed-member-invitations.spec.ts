import { Logger } from '@nestjs/common';

const mockFindMany = jest.fn();
const mockUpdateMany = jest.fn();

jest.mock('@db', () => ({
  db: {
    invitation: {
      findMany: (...args: unknown[]) => mockFindMany(...args),
      updateMany: (...args: unknown[]) => mockUpdateMany(...args),
    },
  },
}));

import type { Prisma } from '@db';
import {
  cancelRemovedMemberInvitations,
  deactivateAndCancelInvitations,
  supersedePendingInvitations,
} from './cancel-removed-member-invitations';
import {
  invitationRow as row,
  invitationTable,
  type InvitationRow,
} from './cancel-removed-member-invitations-fixtures-spec';

describe('cancel-removed-member-invitations', () => {
  let rows: InvitationRow[];

  beforeEach(() => {
    jest.clearAllMocks();
    rows = [
      row({ id: 'inv_to_member', email: 'Alice@Example.com' }),
      row({
        id: 'inv_from_member',
        email: 'friend@elsewhere.dev',
        inviterId: 'usr_alice',
      }),
      row({
        id: 'inv_other_org',
        organizationId: 'org_2',
        email: 'alice@example.com',
        inviterId: 'usr_alice',
      }),
      row({
        id: 'inv_accepted',
        email: 'alice@example.com',
        status: 'accepted',
      }),
      row({ id: 'inv_unrelated', email: 'bob@example.com' }),
      row({
        id: 'inv_no_inviter',
        email: 'carol@example.com',
        inviterId: null,
      }),
      row({ id: 'inv_lookalike_dot', email: 'j.smith@acme.com' }),
      row({ id: 'inv_lookalike_prefix', email: 'abc@acme.com' }),
    ];
    const table = invitationTable(rows);
    mockFindMany.mockImplementation(table.findMany);
    mockUpdateMany.mockImplementation(table.updateMany);
  });

  const statusOf = (id: string) => rows.find((r) => r.id === id)?.status;

  describe('cancelRemovedMemberInvitations', () => {
    it('cancels pending invitations to the member (any casing) and sent by them, in that organization only', async () => {
      const count = await cancelRemovedMemberInvitations({
        organizationId: 'org_1',
        userId: 'usr_alice',
        email: 'alice@example.com',
      });

      expect(count).toBe(2);
      expect(statusOf('inv_to_member')).toBe('canceled');
      expect(statusOf('inv_from_member')).toBe('canceled');
      expect(statusOf('inv_other_org')).toBe('pending');
      expect(statusOf('inv_accepted')).toBe('accepted');
      expect(statusOf('inv_unrelated')).toBe('pending');
      expect(statusOf('inv_no_inviter')).toBe('pending');
    });

    it.each([
      ['_', 'j_smith@acme.com', 'inv_lookalike_dot'],
      ['%', 'a%@acme.com', 'inv_lookalike_prefix'],
    ])(
      'treats %s in the address literally, not as a wildcard',
      async (_char, email, lookalike) => {
        const count = await cancelRemovedMemberInvitations({
          organizationId: 'org_1',
          userId: 'usr_removed',
          email,
        });

        expect(count).toBe(0);
        expect(statusOf(lookalike)).toBe('pending');
        expect(mockUpdateMany).not.toHaveBeenCalled();
      },
    );

    it('runs both queries on the transaction client when one is given', async () => {
      const table = invitationTable(rows);
      const tx = {
        findMany: jest.fn(table.findMany),
        updateMany: jest.fn(table.updateMany),
      };

      await cancelRemovedMemberInvitations({
        organizationId: 'org_1',
        userId: 'usr_alice',
        email: 'alice@example.com',
        client: { invitation: tx } as unknown as Prisma.TransactionClient,
      });

      expect(tx.updateMany).toHaveBeenCalledTimes(1);
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it('never widens to the whole organization when the email is missing', async () => {
      await cancelRemovedMemberInvitations({
        organizationId: 'org_1',
        userId: 'usr_alice',
        email: '',
      });

      expect(
        rows.filter((r) => r.status === 'canceled').map((r) => r.id),
      ).toEqual(['inv_from_member']);
    });

    it('refuses to run with neither a userId nor an email', async () => {
      await expect(
        cancelRemovedMemberInvitations({
          organizationId: 'org_1',
          userId: '',
          email: '',
        }),
      ).rejects.toThrow(/without their userId or email/);
      expect(mockFindMany).not.toHaveBeenCalled();
    });

    it('logs and rethrows a failed write instead of swallowing it', async () => {
      const errorSpy = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      mockUpdateMany.mockRejectedValueOnce(new Error('connection reset'));

      await expect(
        cancelRemovedMemberInvitations({
          organizationId: 'org_1',
          userId: 'usr_alice',
          email: 'alice@example.com',
        }),
      ).rejects.toThrow('connection reset');
      expect(errorSpy).toHaveBeenCalled();
      errorSpy.mockRestore();
    });
  });

  describe('deactivateAndCancelInvitations', () => {
    it('cancels before and again after the deactivation write', async () => {
      const deactivate = jest.fn(async () => {
        rows.push(
          row({ id: 'inv_raced', email: 'x@y.z', inviterId: 'usr_alice' }),
        );
      });

      await deactivateAndCancelInvitations({
        organizationId: 'org_1',
        userId: 'usr_alice',
        email: 'alice@example.com',
        deactivate,
      });

      expect(deactivate).toHaveBeenCalledTimes(1);
      expect(statusOf('inv_to_member')).toBe('canceled');
      expect(statusOf('inv_raced')).toBe('canceled');
    });

    it('does not deactivate when the first cancellation fails', async () => {
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      mockFindMany.mockRejectedValueOnce(new Error('connection reset'));
      const deactivate = jest.fn();

      await expect(
        deactivateAndCancelInvitations({
          organizationId: 'org_1',
          userId: 'usr_alice',
          email: 'alice@example.com',
          deactivate,
        }),
      ).rejects.toThrow('connection reset');
      expect(deactivate).not.toHaveBeenCalled();
    });
  });

  describe('supersedePendingInvitations', () => {
    it('cancels older pending invitations to the same address and keeps the new one', async () => {
      const keepCreatedAt = new Date('2026-02-01T00:00:00Z');
      rows.push(
        row({ id: 'inv_new', email: 'alice@example.com', createdAt: keepCreatedAt }),
      );

      const count = await supersedePendingInvitations({
        organizationId: 'org_1',
        email: 'alice@example.com',
        keepInvitationId: 'inv_new',
        keepCreatedAt,
      });

      expect(count).toBe(1);
      expect(statusOf('inv_to_member')).toBe('canceled');
      expect(statusOf('inv_new')).toBe('pending');
      expect(statusOf('inv_other_org')).toBe('pending');
      expect(statusOf('inv_accepted')).toBe('accepted');
      expect(statusOf('inv_from_member')).toBe('pending');
    });

    it('treats wildcards in the address literally', async () => {
      const count = await supersedePendingInvitations({
        organizationId: 'org_1',
        email: 'j_smith@acme.com',
        keepInvitationId: 'inv_new',
        keepCreatedAt: new Date('2026-02-01T00:00:00Z'),
      });

      expect(count).toBe(0);
      expect(statusOf('inv_lookalike_dot')).toBe('pending');
    });

    it('lets two concurrent invitations to one address never cancel the newer one', async () => {
      const firstAt = new Date('2026-02-01T00:00:00Z');
      const secondAt = new Date('2026-02-01T00:00:01Z');
      rows.push(
        row({ id: 'inv_first', email: 'dana@example.com', createdAt: firstAt }),
        row({ id: 'inv_second', email: 'dana@example.com', createdAt: secondAt }),
      );

      await supersedePendingInvitations({
        organizationId: 'org_1',
        email: 'dana@example.com',
        keepInvitationId: 'inv_second',
        keepCreatedAt: secondAt,
      });
      await supersedePendingInvitations({
        organizationId: 'org_1',
        email: 'dana@example.com',
        keepInvitationId: 'inv_first',
        keepCreatedAt: firstAt,
      });

      expect(statusOf('inv_first')).toBe('canceled');
      expect(statusOf('inv_second')).toBe('pending');
    });
  });
});
