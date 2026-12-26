import { expect, test, type Page } from '@playwright/test';

const MOCK_ORIGIN = new URL(
  process.env.MOCKATOO_URL || 'https://app.mockatoo.globalunderdog.com',
).origin;

const TEST_EMAIL = process.env.MOCKATOO_TEST_EMAIL;
const TEST_PASSWORD = process.env.MOCKATOO_TEST_PASSWORD;

function withEmailTag(email: string, tag: string): string {
  const atIndex = email.indexOf('@');
  if (atIndex === -1) {
    return email;
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  return `${local}+${tag}@${domain}`;
}

async function startGoogleSignIn(page: Page): Promise<void> {
  await page.goto('/auth', { waitUntil: 'domcontentloaded' });
  const googleButton = page.getByRole('button', { name: /continue with google/i });
  await expect(googleButton).toBeVisible();
  await googleButton.click();
  await page.waitForURL((url) => url.origin === MOCK_ORIGIN, { timeout: 15_000 });
}

async function submitMockatooCredentials(
  page: Page,
  { email, password }: { email: string; password: string },
): Promise<void> {
  await page.locator('input[type="email"], input[name="email"]').first().fill(email);
  await page
    .locator('input[type="password"], input[name="password"]')
    .first()
    .fill(password);
  await page.locator('button[type="submit"]').first().click();
}

test.describe('Google OAuth via Mockatoo', () => {
  test('redirects Continue with Google on /auth to mock sign-in page', async ({ page }) => {
    await startGoogleSignIn(page);
    expect(page.url()).toContain(MOCK_ORIGIN);
  });

  test('completes full Google sign-in through Better Auth callback', async ({
    page,
    context,
  }) => {
    test.skip(
      !TEST_EMAIL || !TEST_PASSWORD,
      'MOCKATOO_TEST_EMAIL and MOCKATOO_TEST_PASSWORD must be set',
    );

    const freshEmail = withEmailTag(TEST_EMAIL!, `e2e-${Date.now()}`);
    await startGoogleSignIn(page);
    await submitMockatooCredentials(page, {
      email: freshEmail,
      password: TEST_PASSWORD!,
    });

    await page.waitForURL((url) => url.origin !== MOCK_ORIGIN, { timeout: 20_000 });
    await page.waitForURL((url) => !url.pathname.startsWith('/auth'), {
      timeout: 15_000,
    });

    const cookies = await context.cookies();
    const hasSessionCookie = cookies.some((c) => c.name.endsWith('session_token'));
    expect(hasSessionCookie).toBe(true);
  });

  test('refuses sign-in when provider returns unverified email (#3655)', async ({
    page,
    context,
  }) => {
    test.skip(
      !TEST_EMAIL || !TEST_PASSWORD,
      'MOCKATOO_TEST_EMAIL and MOCKATOO_TEST_PASSWORD must be set',
    );

    const unverifiedEmail = withEmailTag(TEST_EMAIL!, 'unverified');
    await startGoogleSignIn(page);
    await submitMockatooCredentials(page, {
      email: unverifiedEmail,
      password: TEST_PASSWORD!,
    });

    await page.waitForURL((url) => url.origin !== MOCK_ORIGIN, { timeout: 20_000 });

    const cookies = await context.cookies();
    const hasSessionCookie = cookies.some((c) => c.name.endsWith('session_token'));
    expect(hasSessionCookie).toBe(false);
  });
});
