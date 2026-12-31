import { isIP } from 'node:net';
import { checkServerIdentity, type PeerCertificate } from 'node:tls';

// Each app keeps an identical copy in <app>/prisma/ssl-config.ts, because the
// app builds do not always build this package. ssl-config-copies.test.ts
// keeps the copies the same as this file.

type CheckIdentity = (host: string, cert: PeerCertificate) => Error | undefined;
type VerifiedTls = { checkServerIdentity: CheckIdentity };
type UnverifiedTls = { rejectUnauthorized: false };

export type SslConfig = undefined | VerifiedTls | UnverifiedTls;

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1']);
const AWS_RDS_DOMAIN_SUFFIX = '.rds.amazonaws.com';

function urlHost(connectionString: string): string | undefined {
  try {
    const { hostname } = new URL(connectionString);
    return hostname.replace(/^\[/, '').replace(/\]$/, '');
  } catch {
    // Malformed URL — be conservative and treat as remote so we don't
    // accidentally disable TLS verification.
    return undefined;
  }
}

function certificateDnsNames(cert: PeerCertificate): string[] {
  return (cert.subjectaltname ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith('DNS:'))
    .map((entry) => entry.slice('DNS:'.length).toLowerCase());
}

function isAwsRdsCertificate(cert: PeerCertificate): boolean {
  const names = certificateDnsNames(cert);
  if (names.length === 0) return false;
  return names.every((name) => name.endsWith(AWS_RDS_DOMAIN_SUFFIX));
}

// AWS RDS Proxy behind a load balancer or a VPC endpoint has a host name that
// the proxy certificate does not name. Only AWS can get a certificate for an
// rds.amazonaws.com name, so a certificate that names only such hosts still
// proves an AWS database. Any other certificate must name the host that we
// connect to.
export function checkDatabaseServerIdentity(
  host: string,
  cert: PeerCertificate,
): Error | undefined {
  const error = checkServerIdentity(host, cert);
  if (!error || isAwsRdsCertificate(cert)) return undefined;
  return error;
}

function insecureTlsAllowed(env: Partial<NodeJS.ProcessEnv>): boolean {
  if (env.PRISMA_ALLOW_INSECURE_TLS !== '1') return false;
  if (env.NODE_ENV === 'production') {
    throw new Error(
      'PRISMA_ALLOW_INSECURE_TLS=1 is not permitted when NODE_ENV is production. Remove it, and add the CA of your database to NODE_EXTRA_CA_CERTS if Node does not trust it.',
    );
  }
  console.warn(
    'PRISMA_ALLOW_INSECURE_TLS=1: the database TLS certificate is NOT verified, also if DATABASE_URL sets sslmode. Never use this in production.',
  );
  return true;
}

export function resolveSslConfig(
  databaseUrl: string,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): SslConfig {
  const databaseHost = urlHost(databaseUrl);
  if (databaseHost && LOCAL_HOSTNAMES.has(databaseHost)) return undefined;
  if (insecureTlsAllowed(env)) return { rejectUnauthorized: false };
  // The chain is verified against Node's default trust store (plus
  // NODE_EXTRA_CA_CERTS), and the certificate must name the database host.
  // Do not set `ssl.ca`: it replaces the default store, and the RDS bundle
  // does not contain Amazon Root CA 1, where RDS Proxy chains terminate
  // (P1011 / TlsConnectionError).
  if (!databaseHost || !isIP(databaseHost)) {
    return { checkServerIdentity: checkDatabaseServerIdentity };
  }
  // pg sends no server name for an IP address, and Node 22 then gives
  // 'localhost' to the check. Use the IP address from the URL instead.
  return {
    checkServerIdentity: (_host, cert) => {
      return checkDatabaseServerIdentity(databaseHost, cert);
    },
  };
}
