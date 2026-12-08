/**
 * Number of reverse-proxy hops Express may trust when it derives `req.ip`
 * from X-Forwarded-For, read from TRUST_PROXY_HOPS.
 *
 * Unset or invalid means 0: a self-hosted API exposed directly to the
 * internet must not believe a caller-written X-Forwarded-For. Deployments
 * behind a load balancer set it to the hop count (1 for a single ALB), so
 * Express takes the address that proxy observed. Never `true`: that trusts
 * every hop and makes `req.ip` the leftmost, caller-chosen entry.
 */
export function trustProxyHops(value: string | undefined): number {
  if (!value || !/^\d+$/.test(value.trim())) return 0;
  return Number.parseInt(value.trim(), 10);
}
