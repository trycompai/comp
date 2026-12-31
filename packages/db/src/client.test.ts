import { describe, expect, it, spyOn } from 'bun:test';
import type { PeerCertificate } from 'node:tls';
import { resolveSslConfig } from './ssl-config';

const REMOTE_URL = 'postgresql://u:p@db.example.com:5432/x';

function certFor(dnsNames: string[], commonName = dnsNames[0] ?? 'example.com'): PeerCertificate {
  const subjectaltname = dnsNames.map((name) => `DNS:${name}`).join(', ');
  const cert: Partial<PeerCertificate> = {
    subject: { C: '', ST: '', L: '', O: '', OU: '', CN: commonName },
    subjectaltname: subjectaltname || undefined,
  };
  return cert as PeerCertificate;
}

function identityCheck(databaseUrl: string) {
  const result = resolveSslConfig(databaseUrl, {});
  if (!result || !('checkServerIdentity' in result)) {
    throw new Error('expected a host name check');
  }
  return result.checkServerIdentity;
}

describe('resolveSslConfig', () => {
  it('returns undefined for localhost', () => {
    expect(resolveSslConfig('postgresql://u:p@localhost:5432/x', {})).toBeUndefined();
  });

  it('returns undefined for 127.0.0.1', () => {
    expect(resolveSslConfig('postgresql://u:p@127.0.0.1:5432/x', {})).toBeUndefined();
  });

  it('returns undefined for ::1', () => {
    expect(resolveSslConfig('postgresql://u:p@[::1]:5432/x', {})).toBeUndefined();
  });

  it('returns rejectUnauthorized:false when PRISMA_ALLOW_INSECURE_TLS=1 outside production', () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    expect(
      resolveSslConfig(REMOTE_URL, { PRISMA_ALLOW_INSECURE_TLS: '1', NODE_ENV: 'development' }),
    ).toEqual({ rejectUnauthorized: false });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('refuses PRISMA_ALLOW_INSECURE_TLS=1 when NODE_ENV is production', () => {
    expect(() =>
      resolveSslConfig(REMOTE_URL, { PRISMA_ALLOW_INSECURE_TLS: '1', NODE_ENV: 'production' }),
    ).toThrow(/PRISMA_ALLOW_INSECURE_TLS/);
  });

  it('treats malformed URLs as remote (defensive)', () => {
    const result = resolveSslConfig('not-a-valid-url', {});
    expect(result).toBeDefined();
    expect(result && 'checkServerIdentity' in result).toBe(true);
  });
});

describe('database server identity check', () => {
  it('accepts a certificate that names the database host', () => {
    const check = identityCheck(REMOTE_URL);
    expect(check('db.example.com', certFor(['db.example.com']))).toBeUndefined();
  });

  it('accepts a wildcard certificate that covers the database host', () => {
    const check = identityCheck(REMOTE_URL);
    expect(check('db.example.com', certFor(['*.example.com']))).toBeUndefined();
  });

  it('refuses a certificate for a different host', () => {
    const check = identityCheck(REMOTE_URL);
    expect(check('db.example.com', certFor(['other.example.net']))).toBeInstanceOf(Error);
  });

  it('refuses a certificate without DNS names', () => {
    const check = identityCheck(REMOTE_URL);
    expect(check('db.example.com', certFor([], 'other.example.net'))).toBeInstanceOf(Error);
  });

  it('refuses a certificate for a different host when the URL uses an IP address', () => {
    const check = identityCheck('postgresql://u:p@203.0.113.10:5432/x');
    expect(check('203.0.113.10', certFor(['db.example.com']))).toBeInstanceOf(Error);
  });

  // Node 22 gives 'localhost' to the check when the client connects to an IP address.
  it.each([
    ['203.0.113.10', '203.0.113.10'],
    ['[2001:db8::10]', '2001:DB8:0:0:0:0:0:10'],
  ])('checks the IP address of the URL %s, not the host from Node', (urlHost, certIp) => {
    const check = identityCheck(`postgresql://u:p@${urlHost}:5432/x`);
    const cert = { ...certFor([]), subjectaltname: `IP Address:${certIp}` };
    expect(check('localhost', cert)).toBeUndefined();
    expect(check('localhost', certFor(['localhost']))).toBeInstanceOf(Error);
  });

  it('accepts an AWS RDS certificate for a different host name (RDS Proxy)', () => {
    const check = identityCheck('postgresql://u:p@db-nlb.example.com:5432/x');
    const cert = certFor([
      '*.proxy-abc123.us-east-1.rds.amazonaws.com',
      '*.endpoint.proxy-abc123.us-east-1.rds.amazonaws.com',
    ]);
    expect(check('db-nlb.example.com', cert)).toBeUndefined();
  });

  it('refuses a look-alike domain that only contains rds.amazonaws.com', () => {
    const check = identityCheck(REMOTE_URL);
    const cert = certFor(['db.rds.amazonaws.com.example.net']);
    expect(check('db.example.com', cert)).toBeInstanceOf(Error);
  });

  it('refuses a certificate that mixes AWS RDS names and other names', () => {
    const check = identityCheck(REMOTE_URL);
    const cert = certFor(['db.us-east-1.rds.amazonaws.com', 'other.example.net']);
    expect(check('db.example.com', cert)).toBeInstanceOf(Error);
  });
});
