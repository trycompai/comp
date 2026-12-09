import { logger } from '@trigger.dev/sdk';
import { getDomain } from 'tldts';
import { isUrlTiedToVendor } from './research-input';

// Well-known trust portal domains that vendors use to host their security pages
export const TRUSTED_PORTAL_DOMAINS = [
  'trust.page', // SafeBase
  'vanta.com', // Vanta trust centers
  'drata.com', // Drata trust centers
  'safebase.io', // SafeBase
  'securityscorecard.com',
  'whistic.com',
  'conveyor.com',
  'trustcloud.ai',
  'scrut.io',
  'tugboatlogic.com',
  'laika.com',
];

/**
 * Checks whether a URL belongs to or is related to the given vendor domain.
 * Accepts:
 * - Exact domain match: github.com
 * - Subdomains: trust.github.com, security.github.com
 * - Third-party trust portals with vendor name in subdomain: ghec.github.trust.page
 * - Known trust portal domains with vendor name in the path or subdomain
 */
export function isUrlFromVendorDomain(
  url: string,
  vendorDomain: string,
): boolean {
  try {
    const parsed = new URL(url);
    const hostname = parsed.hostname.toLowerCase();
    const domain = vendorDomain.toLowerCase();
    const vendorName = domain.split('.')[0]; // "github" from "github.com"

    // Direct match: github.com or *.github.com
    if (hostname === domain || hostname.endsWith(`.${domain}`)) {
      return true;
    }

    // Third-party trust portal with vendor name in hostname
    // e.g., ghec.github.trust.page, github.safebase.io
    if (hostname.includes(vendorName)) {
      const isKnownPortal = TRUSTED_PORTAL_DOMAINS.some(
        (portal) => hostname === portal || hostname.endsWith(`.${portal}`),
      );
      if (isKnownPortal) return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Extracts the root registrable domain from a vendor website URL.
 * Strips subdomains (including www.) to return the base domain.
 * For example, "https://app.slack.com" → "slack.com".
 * Returns null if the URL is invalid.
 */
export function extractVendorDomain(website: string): string | null {
  try {
    const urlObj = new URL(
      /^https?:\/\//i.test(website) ? website : `https://${website}`,
    );
    const domain = getDomain(urlObj.hostname);
    return domain?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

/**
 * Validates a URL the research agent returned: a well-formed HTTP(S) URL on
 * the vendor's registrable domain or an allowlisted trust portal tied to it.
 * The agent reads pages a customer can steer, so off-domain URLs are dropped.
 */
export function validateVendorUrl(
  url: string | null | undefined,
  vendorDomain: string,
  label: string,
): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  if (!trimmed) return null;

  // Normalize: add https if looks like a bare domain
  const looksLikeDomain =
    !/^https?:\/\//i.test(trimmed) &&
    /^[a-z0-9.-]+\.[a-z]{2,}([/].*)?$/i.test(trimmed);
  const candidate = looksLikeDomain ? `https://${trimmed}` : trimmed;

  try {
    const u = new URL(candidate);
    if (!['http:', 'https:'].includes(u.protocol)) return null;
    const normalized = u.toString();
    if (
      !isUrlTiedToVendor({
        url: normalized,
        vendorDomain,
        portalDomains: TRUSTED_PORTAL_DOMAINS,
      })
    ) {
      logger.warn('Dropping research URL outside the vendor domain', {
        label,
        vendorDomain,
        host: u.hostname,
      });
      return null;
    }
    return normalized;
  } catch {
    return null;
  }
}

/**
 * Returns true if the given hostname matches (or is a subdomain of)
 * a known third-party trust portal (SafeBase, Vanta, Drata, etc.).
 * Used to gate the trust-portal deep-scrape pass: those portals are
 * already handled well by the Firecrawl Agent, so we skip them.
 */
export function isKnownThirdPartyPortalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return TRUSTED_PORTAL_DOMAINS.some(
    (portal) => lower === portal || lower.endsWith(`.${portal}`),
  );
}
