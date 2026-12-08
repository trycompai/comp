import { env } from '@/env.mjs';
import { hasPermission } from '@/lib/permissions';
import { requireApiPermission } from '@/lib/permissions.server';
import type { researchVendor } from '@/trigger/tasks/scrape/research';
import { db } from '@db/server';
import { client } from '@trycompai/kv';
import { tasks } from '@trigger.dev/sdk';
import { Ratelimit } from '@upstash/ratelimit';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';

// Each run is a paid crawl on a queue shared by every tenant. Self-hosted
// installs without Redis keep research working, as the app's other limits do.
const ratelimit =
  env.UPSTASH_REDIS_REST_URL && env.UPSTASH_REDIS_REST_TOKEN
    ? new Ratelimit({
        limiter: Ratelimit.slidingWindow(10, '1 m'),
        redis: client,
        prefix: 'ratelimit:vendor-research',
      })
    : undefined;

/**
 * POST /api/vendors/[vendorId]/research
 *
 * Researches the website of one of the caller's vendors, filling the shared
 * GlobalVendors catalogue. Needs an active membership with `vendor:create`
 * in an activated organization, and only crawls a website already stored on
 * a vendor of that organization.
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ vendorId: string }> },
) {
  try {
    const ctx = await requireApiPermission(req, 'vendor', 'create');
    if (ctx instanceof NextResponse) return ctx;
    const { organizationId, userId } = ctx;
    if (!hasPermission(ctx.permissions, 'vendor', 'read')) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const { vendorId } = await params;
    const [member, organization, vendor] = await Promise.all([
      db.member.findFirst({
        where: { userId, organizationId, deactivated: false },
        select: { isActive: true },
      }),
      db.organization.findUnique({
        where: { id: organizationId },
        select: { hasAccess: true },
      }),
      db.vendor.findFirst({
        where: { id: vendorId, organizationId },
        select: { website: true },
      }),
    ]);

    if (!member?.isActive || !organization?.hasAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    if (!vendor) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }

    const website = z.string().url().safeParse(vendor.website);
    if (!website.success) {
      return NextResponse.json(
        { error: 'Vendor has no valid website to research' },
        { status: 400 },
      );
    }

    if (ratelimit && !(await ratelimit.limit(organizationId)).success) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }

    // The task-status route only shows runs tagged with the caller's org.
    const handle = await tasks.trigger<typeof researchVendor>(
      'research-vendor',
      { website: website.data },
      { tags: [organizationId] },
    );

    return NextResponse.json({ success: true, handle });
  } catch (error) {
    console.error('Error in research vendor:', error);
    return NextResponse.json({ error: 'Failed to trigger vendor research' }, { status: 500 });
  }
}
