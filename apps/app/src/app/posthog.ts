import { db } from '@db/server';
import type { Properties } from 'posthog-js';
import type { PostHog } from 'posthog-node';

let posthogInstance: PostHog | null = null;

async function getPostHogClient(): Promise<PostHog | null> {
  if (posthogInstance) {
    return posthogInstance;
  }

  const apiKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  const apiHost = process.env.NEXT_PUBLIC_POSTHOG_HOST;

  if (apiKey && apiHost) {
    const { PostHog } = await import('posthog-node');
    posthogInstance = new PostHog(apiKey, {
      flushAt: 1,
      flushInterval: 0,
    });
    return posthogInstance;
  }

  return null;
}

export { getPostHogClient };

export async function track(distinctId: string, eventName: string, properties?: Properties) {
  const client = await getPostHogClient();
  if (!client) return;

  client.capture({
    distinctId,
    event: eventName,
    properties,
  });
}

export async function identify(distinctId: string, properties?: Properties) {
  const client = await getPostHogClient();
  if (!client) return;

  client.identify({
    distinctId,
    properties,
  });
}

/**
 * Server-side flag evaluation. With `groups.organization`, PostHog is asked
 * WITHOUT groups: organization group properties can be written by anyone who
 * holds the public project key, so per-org state comes only from the
 * admin-managed `OrganizationFeatureFlag` rows, which win over PostHog.
 */
export async function getFeatureFlags(
  distinctId: string,
  options?: { groups?: Record<string, string> },
): Promise<Record<string, string | boolean>> {
  const client = await getPostHogClient();
  const flags = client ? await client.getAllFlags(distinctId) : {};

  const organizationId = options?.groups?.organization;
  if (!organizationId) return flags;

  const rows = await db.organizationFeatureFlag.findMany({
    where: { organizationId },
    select: { flagKey: true, enabled: true },
  });
  const overlay = Object.fromEntries(rows.map((r) => [r.flagKey, r.enabled]));
  return { ...flags, ...overlay };
}
