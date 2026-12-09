/**
 * Private networks the deployment operator allows integration checks to reach,
 * for example a firewall or ticketing system on the same LAN as a self-hosted
 * install. Set by the operator in `INTEGRATION_ALLOWED_PRIVATE_NETWORKS` as a
 * comma-separated list of CIDRs or single addresses. Tenants cannot change it.
 */
export const ALLOWED_PRIVATE_NETWORKS_ENV = 'INTEGRATION_ALLOWED_PRIVATE_NETWORKS';

export type AllowedNetwork = { address: string; prefix: number; family: 'ipv4' | 'ipv6' };

export function parseAllowedPrivateNetworks({
  value,
  isIP,
}: {
  value: string | undefined;
  isIP: (input: string) => number;
}): AllowedNetwork[] {
  if (!value) return [];
  const networks: AllowedNetwork[] = [];
  for (const entry of value.split(',')) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const [address = '', prefixText] = trimmed.split('/');
    const version = isIP(address);
    const maxPrefix = version === 6 ? 128 : 32;
    const prefix = prefixText === undefined ? maxPrefix : Number(prefixText);
    if (version === 0 || !Number.isInteger(prefix) || prefix < 0 || prefix > maxPrefix) {
      console.warn(`[integration-platform] Ignoring invalid ${ALLOWED_PRIVATE_NETWORKS_ENV} entry: ${trimmed}`);
      continue;
    }
    networks.push({ address, prefix, family: version === 6 ? 'ipv6' : 'ipv4' });
  }
  return networks;
}
