// buildChanges -> constants.ts imports enums from @db; provide minimal stubs so
// the util can be exercised in isolation without a real Prisma client.
jest.mock('@db', () => ({
  AuditLogEntityType: {},
  CommentEntityType: {},
}));

import { boundAuditValue, buildChanges } from './audit-log.utils';

describe('audit log redaction (buildChanges)', () => {
  it('redacts the TOTP seed like other secrets, and keeps non-secret fields', () => {
    const changes = buildChanges(
      {
        username: 'user@example.com',
        password: 'hunter2',
        totpSeed: 'JBSWY3DPEHPK3PXP',
      },
      null,
      {},
    );

    expect(changes).not.toBeNull();
    // The authenticator seed is a reusable MFA secret — must be redacted like
    // the password, never written to the audit log in cleartext.
    expect(changes?.totpSeed.current).toBe('[REDACTED]');
    expect(changes?.password.current).toBe('[REDACTED]');
    // A non-secret identifier is still recorded for a useful audit trail.
    expect(changes?.username.current).toBe('user@example.com');
    // Belt and braces: the raw seed must not appear anywhere in the payload.
    expect(JSON.stringify(changes)).not.toContain('JBSWY3DPEHPK3PXP');
  });

  it('redacts a runtime totpCode as well', () => {
    const changes = buildChanges({ totpCode: '123456' }, null, {});
    expect(changes?.totpCode.current).toBe('[REDACTED]');
  });

  it('records upload metadata but never the base64 file bytes', () => {
    const fileData = Buffer.from('confidential evidence').toString('base64');
    const changes = buildChanges(
      { fileName: 'q.xlsx', fileType: 'application/pdf', fileData },
      null,
      {},
    );
    expect(changes).toEqual({
      fileName: { previous: null, current: 'q.xlsx' },
      fileType: { previous: null, current: 'application/pdf' },
    });
  });

  it('bounds the length of any stored string', () => {
    const long = 'x'.repeat(5_000);
    const changes = buildChanges(
      { notes: long, tags: [long, 'short'] },
      null,
      {},
    );
    const notes = changes?.notes.current as string;
    expect(notes.startsWith('x'.repeat(2_000))).toBe(true);
    expect(notes).toContain('[truncated, 5000 characters]');
    expect(notes.length).toBeLessThan(2_100);
    const [tag, short] = changes?.tags.current as string[];
    expect(tag.length).toBeLessThan(2_100);
    expect(short).toBe('short');
  });

  it('bounds resolved member labels too', () => {
    const changes = buildChanges({ assigneeId: 'mem_1' }, null, {
      mem_1: 'n'.repeat(5_000),
    });
    expect(changes?.assignee.current).toContain('[truncated,');
  });

  it('bounds structured values stored whole', () => {
    expect(boundAuditValue('n'.repeat(5_000))).toContain('[truncated,');
    expect(boundAuditValue([{ text: 'p'.repeat(5_000) }])).toMatch(
      /^\[omitted, \d+ characters\]$/,
    );
    expect(boundAuditValue({ a: 1 })).toEqual({ a: 1 });
  });
});
