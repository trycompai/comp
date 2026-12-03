import { LoginForm } from '@/components/login-form';
import { env } from '@/env.mjs';
import { auth } from '@/utils/auth';
import { getSafeRedirectPath } from '@/utils/auth-callback';
import { buildOAuthResumePath, getSearchParam, type SearchParams } from '@/utils/oauth-query';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@trycompai/ui/card';
import { Icons } from '@trycompai/ui/icons';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import Link from 'next/link';
import { redirect } from 'next/navigation';

export const metadata: Metadata = {
  title: 'Login | Comp AI',
};

export default async function Page({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const session = await auth.api.getSession({
    headers: await headers(),
  });
  const params = await searchParams;
  const inviteCode = getSearchParam(params, 'inviteCode');
  const safeRedirectTo = getSafeRedirectPath(getSearchParam(params, 'redirectTo'));
  // The hosted-MCP OAuth flow sends the user here with the signed authorization
  // query. Replaying it after sign-in resumes the pending authorization.
  const oauthResumePath = buildOAuthResumePath(params) ?? undefined;

  const orgId = session?.session?.activeOrganizationId;

  if (orgId && inviteCode) {
    // An invite code always takes priority: send the user to the invitation
    // acceptance flow (which validates the invite and applies the role), never
    // to the new-org onboarding wizard.
    redirect(`/invite/${inviteCode}`);
  }

  if (orgId && !inviteCode) {
    redirect('/');
  }

  const showGoogle = !!(env.AUTH_GOOGLE_ID && env.AUTH_GOOGLE_SECRET);
  const showGithub = !!(env.AUTH_GITHUB_ID && env.AUTH_GITHUB_SECRET);
  const showMicrosoft = !!(env.AUTH_MICROSOFT_CLIENT_ID && env.AUTH_MICROSOFT_CLIENT_SECRET);

  return (
    <div className="flex min-h-dvh flex-col text-foreground">
      <main className="flex flex-1 items-center justify-center p-6">
        <Card className="w-full max-w-lg">
          <CardHeader className="text-center space-y-3 pt-10">
            <Icons.Logo className="h-10 w-10 mx-auto" />
            <CardTitle className="text-2xl tracking-tight text-card-foreground">
              Get Started with Comp AI
            </CardTitle>
            <CardDescription className="text-base text-muted-foreground px-4">
              {`Automate SOC 2, ISO 27001 and GDPR compliance with AI.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6 pb-6 px-8">
            <LoginForm
              inviteCode={inviteCode}
              redirectTo={safeRedirectTo}
              oauthResumePath={oauthResumePath}
              showGoogle={showGoogle}
              showGithub={showGithub}
              showMicrosoft={showMicrosoft}
            />
          </CardContent>
          <CardFooter className="pb-10">
            <p className="w-full px-6 text-center text-xs text-muted-foreground">
              By clicking continue, you acknowledge that you have read and agree to the{' '}
              <Link
                href="https://trycomp.ai/terms-and-conditions"
                className="underline hover:text-primary"
              >
                Terms and Conditions
              </Link>{' '}
              and{' '}
              <Link
                href="https://trycomp.ai/privacy-policy"
                className="underline hover:text-primary"
              >
                Privacy Policy
              </Link>
              .
            </p>
          </CardFooter>
        </Card>
      </main>
    </div>
  );
}
