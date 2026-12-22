import { resolveSslConfig, type SslConfig } from './ssl-config';

// The API image sets NODE_EXTRA_CA_CERTS, so the API always verifies TLS when
// it is set. Without it, the API refuses a remote database unless the
// non-production opt-out PRISMA_ALLOW_INSECURE_TLS=1 is set.
export function resolveApiSslConfig(
  databaseUrl: string,
  env: Partial<NodeJS.ProcessEnv> = process.env,
): SslConfig {
  if (env.NODE_EXTRA_CA_CERTS) {
    return resolveSslConfig(databaseUrl, {
      ...env,
      PRISMA_ALLOW_INSECURE_TLS: undefined,
    });
  }
  const ssl = resolveSslConfig(databaseUrl, env);
  if (ssl === undefined || 'rejectUnauthorized' in ssl) return ssl;
  throw new Error(
    'Refusing to connect to a non-local Postgres without TLS verification. Set NODE_EXTRA_CA_CERTS to a CA bundle, or set PRISMA_ALLOW_INSECURE_TLS=1 outside production if you intentionally want unverified TLS.',
  );
}
