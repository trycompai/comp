import { createHmac, randomBytes } from 'node:crypto';
import { db, Departments } from '@db/server';
import { NextRequest, NextResponse } from 'next/server';

// Force dynamic rendering for this route
export const dynamic = 'force-dynamic';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;

interface TestLoginBody {
  email?: unknown;
  name?: unknown;
  skipOrg?: unknown;
  hasAccess?: unknown;
}

function getSessionCookieName(): string {
  const baseUrl = process.env.BASE_URL || '';
  if (baseUrl.includes('staging.trycomp.ai')) {
    return 'staging.session_token';
  }
  if (baseUrl.includes('trycomp.ai')) {
    return 'better-auth.session_token';
  }
  return 'local.session_token';
}

function signSessionToken(token: string): string {
  const secret = process.env.SECRET_KEY || process.env.AUTH_SECRET;
  if (!secret) {
    return token;
  }
  const signature = createHmac('sha256', secret).update(token).digest('base64');
  return `${token}.${signature}`;
}

function parseEmail(rawEmail: unknown): string {
  if (typeof rawEmail === 'string' && rawEmail.trim().length > 0) {
    return rawEmail.trim().toLowerCase();
  }
  return `test-${Date.now()}-${randomBytes(4).toString('hex')}@example.com`;
}

// This endpoint is ONLY for E2E tests - never enable in production!
export async function POST(request: NextRequest) {
  // SECONDARY GUARD: Block in production even if E2E_TEST_MODE is accidentally set
  if (process.env.NODE_ENV === 'production') {
    return NextResponse.json({ error: 'Not available in production' }, { status: 404 });
  }

  // Only allow in E2E test mode
  if (process.env.E2E_TEST_MODE !== 'true') {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 });
  }

  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(
      () => reject(new Error('Operation timed out after 30 seconds')),
      REQUEST_TIMEOUT_MS,
    );
  });

  try {
    return await Promise.race([handleLogin(request), timeoutPromise]);
  } catch (error) {
    console.error('[TEST-LOGIN] Error in POST handler:', error);
    return NextResponse.json(
      {
        error: 'Failed to create test session',
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 500 },
    );
  } finally {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  }
}

async function handleLogin(request: NextRequest): Promise<NextResponse> {
  let body: TestLoginBody = {};
  try {
    const parsed: unknown = await request.json();
    if (parsed !== null && typeof parsed === 'object') {
      body = parsed as TestLoginBody;
    }
  } catch (err) {
    console.error('[TEST-LOGIN] Failed to parse request body:', err);
    return NextResponse.json(
      { error: 'Invalid request body', details: String(err) },
      { status: 400 },
    );
  }

  const email = parseEmail(body.email);
  const name =
    typeof body.name === 'string' && body.name.trim().length > 0
      ? body.name.trim()
      : `Test User ${Date.now()}`;
  const skipOrg = body.skipOrg === true;
  const hasAccess = body.hasAccess === true;

  const sessionToken = randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);

  const { user, org, session } = await db.$transaction(async (tx) => {
    // Always start with a clean user state for E2E tests
    await tx.user.deleteMany({ where: { email } });

    const createdUser = await tx.user.create({
      data: {
        email,
        name,
        emailVerified: true,
      },
    });

    const createdOrg = skipOrg
      ? null
      : await tx.organization.create({
          data: {
            name: `Test Org ${Date.now()}`,
            hasAccess,
            members: {
              create: {
                userId: createdUser.id,
                role: 'owner',
                department: Departments.it,
                isActive: true,
                fleetDmLabelId: 0,
              },
            },
          },
        });

    const createdSession = await tx.session.create({
      data: {
        userId: createdUser.id,
        token: sessionToken,
        expiresAt,
        activeOrganizationId: createdOrg?.id ?? null,
      },
    });

    return { user: createdUser, org: createdOrg, session: createdSession };
  });

  const response = NextResponse.json({
    success: true,
    user,
    session,
    organizationId: org?.id ?? null,
  });

  response.cookies.set(getSessionCookieName(), signSessionToken(sessionToken), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });

  return response;
}
