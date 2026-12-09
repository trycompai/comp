import { describe, expect, it, vi } from 'vitest';
import { getUnsubscribedEmails, isUserUnsubscribed } from './check-unsubscribe';

type MemberRow = {
  email: string;
  role: string;
  deactivated: boolean;
  isActive: boolean;
};

function makeDb(members: MemberRow[]) {
  const users = [...new Set(members.map((m) => m.email))].map((email) => ({
    email,
    emailNotificationsUnsubscribed: false,
    emailPreferences: null,
    role: 'user',
  }));
  return {
    user: {
      findUnique: vi.fn(async ({ where }: { where: { email: string } }) =>
        users.find((u) => u.email === where.email) ?? null,
      ),
      findMany: vi.fn(async () => users),
    },
    member: {
      findMany: vi.fn(
        async ({
          where,
        }: {
          where: { user: { email: string | { in: string[] } } };
        }) =>
          members
            .filter((m) =>
              typeof where.user.email === 'string'
                ? m.email === where.user.email
                : where.user.email.in.includes(m.email),
            )
            .map((m) => ({ ...m, user: { email: m.email } })),
      ),
    },
    roleNotificationSetting: { findMany: vi.fn(async () => []) },
  };
}

describe('isUserUnsubscribed — inactive membership', () => {
  it('skips a digest queued for a member later set Inactive', async () => {
    const row: MemberRow = { email: 'a@acme.test', role: 'admin', deactivated: false, isActive: true };
    const db = makeDb([row]);
    expect(await isUserUnsubscribed(db, 'a@acme.test', 'weeklyTaskDigest', 'org_1')).toBe(false);

    row.isActive = false;
    expect(await isUserUnsubscribed(db, 'a@acme.test', 'weeklyTaskDigest', 'org_1')).toBe(true);

    row.isActive = true;
    expect(await isUserUnsubscribed(db, 'a@acme.test', 'weeklyTaskDigest', 'org_1')).toBe(false);
  });

  it('treats a deactivated (offboarded) member as not sendable', async () => {
    const db = makeDb([
      { email: 'a@acme.test', role: 'auditor', deactivated: true, isActive: true },
    ]);
    expect(await isUserUnsubscribed(db, 'a@acme.test', 'taskReminders', 'org_1')).toBe(true);
  });
});

describe('getUnsubscribedEmails — inactive membership', () => {
  it('returns inactive and deactivated members, not active ones', async () => {
    const db = makeDb([
      { email: 'active@acme.test', role: 'admin', deactivated: false, isActive: true },
      { email: 'inactive@acme.test', role: 'admin', deactivated: false, isActive: false },
      { email: 'gone@acme.test', role: 'owner', deactivated: true, isActive: true },
    ]);
    const result = await getUnsubscribedEmails(
      db,
      ['active@acme.test', 'inactive@acme.test', 'gone@acme.test'],
      'policyNotifications',
      'org_1',
    );
    expect([...result].sort()).toEqual(['gone@acme.test', 'inactive@acme.test']);
  });
});
