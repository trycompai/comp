import * as dns from 'node:dns';

/** Platform hostnames (and their subdomains) that tenants may never claim or delete. */
const RESERVED_DOMAINS = ['trust.inc', 'trycomp.ai', 'vercel.app'];

export function isReservedDomain(domain: string): boolean {
  const hostname = domain.toLowerCase();
  return RESERVED_DOMAINS.some(
    (reserved) => hostname === reserved || hostname.endsWith(`.${reserved}`),
  );
}

/**
 * The TXT record an organization publishes to prove it controls a domain. It
 * lives on the same root host that checkDnsRecords reads.
 */
export function domainVerificationTxtRecord({
  domain,
  organizationId,
}: {
  domain: string;
  organizationId: string;
}): { host: string; value: string } {
  return {
    host: domain.toLowerCase().split('.').slice(-2).join('.'),
    value: `compai-domain-verification=${organizationId}`,
  };
}

/** Node's resolve(host, 'TXT') returns string[][]; each inner array is one TXT record. */
export function txtRecordMatches(
  records: string[][],
  expected: string | null,
): boolean {
  return (
    expected != null &&
    records.some((segments) => segments.some((s) => s === expected))
  );
}

export async function hasDomainVerificationTxt({
  domain,
  organizationId,
}: {
  domain: string;
  organizationId: string;
}): Promise<boolean> {
  const { host, value } = domainVerificationTxtRecord({
    domain,
    organizationId,
  });
  const records = await dns.promises
    .resolve(host, 'TXT')
    .catch((): string[][] => []);
  return txtRecordMatches(records, value);
}
