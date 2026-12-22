import type { PeerCertificate } from 'node:tls';
import { resolveApiSslConfig } from '../prisma/api-ssl-config';

const REMOTE_URL = 'postgresql://u:p@db.example.com:5432/x';

function certFor(dnsNames: string[]): PeerCertificate {
  const cert: Partial<PeerCertificate> = {
    subject: { C: '', ST: '', L: '', O: '', OU: '', CN: dnsNames[0] ?? '' },
    subjectaltname: dnsNames.map((name) => `DNS:${name}`).join(', '),
  };
  return cert as PeerCertificate;
}

describe('resolveApiSslConfig', () => {
  afterEach(() => jest.restoreAllMocks());

  it('uses no TLS for a local database', () => {
    expect(
      resolveApiSslConfig('postgresql://u:p@localhost:5432/x', {}),
    ).toBeUndefined();
  });

  it('checks the host name of the certificate when NODE_EXTRA_CA_CERTS is set', () => {
    const ssl = resolveApiSslConfig(REMOTE_URL, {
      NODE_EXTRA_CA_CERTS: '/etc/ssl/cert.pem',
    });
    if (!ssl || !('checkServerIdentity' in ssl))
      throw new Error('expected a host name check');
    expect(
      ssl.checkServerIdentity('db.example.com', certFor(['db.example.com'])),
    ).toBeUndefined();
    // Node's tls module builds the error in another realm, so match the message.
    const error = ssl.checkServerIdentity(
      'db.example.com',
      certFor(['other.example.net']),
    );
    expect(error?.message).toMatch(/does not match certificate/);
  });

  it('ignores PRISMA_ALLOW_INSECURE_TLS when NODE_EXTRA_CA_CERTS is set', () => {
    const ssl = resolveApiSslConfig(REMOTE_URL, {
      NODE_EXTRA_CA_CERTS: '/etc/ssl/cert.pem',
      PRISMA_ALLOW_INSECURE_TLS: '1',
      NODE_ENV: 'production',
    });
    expect(ssl && 'checkServerIdentity' in ssl).toBe(true);
  });

  it('refuses a remote database without a CA bundle or opt-out', () => {
    expect(() => resolveApiSslConfig(REMOTE_URL, {})).toThrow(
      /Refusing to connect/,
    );
  });

  it('allows the insecure opt-out outside production', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(
      resolveApiSslConfig(REMOTE_URL, {
        PRISMA_ALLOW_INSECURE_TLS: '1',
        NODE_ENV: 'development',
      }),
    ).toEqual({ rejectUnauthorized: false });
  });

  it('refuses the insecure opt-out in production', () => {
    expect(() =>
      resolveApiSslConfig(REMOTE_URL, {
        PRISMA_ALLOW_INSECURE_TLS: '1',
        NODE_ENV: 'production',
      }),
    ).toThrow(/not permitted when NODE_ENV is production/);
  });
});
