'use client';

import { useSession } from '@/app/lib/auth-client';
import { deviceSignInCode } from '@/app/lib/device-sign-in-code';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  LogoIcon,
  Spinner,
} from '@trycompai/design-system';
import { CheckmarkFilled } from '@trycompai/design-system/icons';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

type Status = 'confirm' | 'redirecting' | 'success' | 'cancelled' | 'error';

const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3333';

// The agent binds this literal address. `localhost` may resolve to [::1] first,
// where another local process could hold the same port and take the code.
const agentCallbackUrl = (port: number) => `http://127.0.0.1:${port}/auth-callback`;

const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const INVALID_LINK = 'Invalid sign-in link. Please try signing in again from the Comp AI agent.';
const OUTDATED_AGENT =
  'Update the Comp AI agent to the latest version, then sign in again from the agent.';

const TITLES: Record<Status, string> = {
  confirm: 'Sign in to the Comp AI agent?',
  redirecting: 'Completing sign-in...',
  success: 'Sign-in complete!',
  cancelled: 'Sign-in cancelled',
  error: 'Sign-in failed',
};

function parseFlow(searchParams: URLSearchParams) {
  const state = searchParams.get('state');
  const port = Number(searchParams.get('callback_port'));
  if (!state || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const codeChallenge = searchParams.get('code_challenge');
  return { state, port, codeChallenge };
}

function flowError(flow: ReturnType<typeof parseFlow>): string {
  if (!flow) return INVALID_LINK;
  if (!flow.codeChallenge || !CODE_CHALLENGE_PATTERN.test(flow.codeChallenge)) {
    return OUTDATED_AGENT;
  }
  return '';
}

async function postToApi<T>({ path, body }: { path: string; body: object }): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || data.message || `Server returned ${response.status}`);
  }
  return response.json();
}

/**
 * Hands a device-agent sign-in code to the agent's localhost callback server.
 *
 * Nothing is issued on page load: anyone can link here with a port of their
 * choosing, and the code is a full login. The code is only minted after the
 * user explicitly authorizes, and the API refuses to mint one without the
 * consent token that step produces. The verification code shown here is also
 * shown by the agent that started the sign-in, so the user can tell this page
 * apart from a link someone sent them.
 */
export default function DeviceCallbackPage() {
  const searchParams = useSearchParams();
  const { data: session } = useSession();
  const flow = parseFlow(searchParams);
  const initialError = flowError(flow);
  const [signInCode, setSignInCode] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>(initialError ? 'error' : 'confirm');
  const [errorMessage, setErrorMessage] = useState(initialError);

  const flowState = initialError ? undefined : flow?.state;
  const flowPort = flow?.port;
  useEffect(() => {
    if (!flowState || !flowPort) return;
    deviceSignInCode({ state: flowState, callbackPort: flowPort }).then(setSignInCode, (err) => {
      console.error('Failed to derive the sign-in code:', err);
      setStatus('error');
      setErrorMessage('Could not prepare sign-in. Please try again from the Comp AI agent.');
    });
  }, [flowState, flowPort]);

  async function handleAuthorize() {
    if (!flow?.codeChallenge) return;
    setStatus('redirecting');
    try {
      const { consent_token } = await postToApi<{ consent_token: string }>({
        path: '/v1/device-agent/auth-consent',
        body: { callback_port: flow.port, state: flow.state, code_challenge: flow.codeChallenge },
      });
      const { code, state, callback_port } = await postToApi<{
        code: string;
        state: string;
        callback_port: number;
      }>({ path: '/v1/device-agent/auth-code', body: { consent_token } });

      window.location.href = `${agentCallbackUrl(callback_port)}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`;
      setStatus('success');
    } catch (err) {
      console.error('Device auth callback failed:', err);
      setStatus('error');
      setErrorMessage(
        err instanceof Error
          ? err.message
          : 'Failed to complete sign-in. Please try again from the Comp AI agent.',
      );
    }
  }

  // The agent waits on its localhost callback until told; without this it
  // keeps its pending sign-in, and hides Sign In, until it times out.
  function handleCancel() {
    setStatus('cancelled');
    if (!flow) return;
    window.location.href = `${agentCallbackUrl(flow.port)}?state=${encodeURIComponent(flow.state)}&error=cancelled`;
  }

  return (
    <div className="flex min-h-dvh flex-col text-foreground">
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-md text-center">
          <Card>
            <CardHeader>
              <div className="flex flex-col items-center gap-3 pt-6">
                <LogoIcon width={40} height={40} />
                <CardTitle>{TITLES[status]}</CardTitle>
              </div>
            </CardHeader>
            <CardContent>
              <div className="pb-6">
                {status === 'confirm' && (
                  <div className="flex flex-col items-center gap-4">
                    <p className="text-sm text-muted-foreground">
                      An app on this computer, such as the Comp AI Device Agent, is asking to sign in
                      {session?.user.email ? (
                        <>
                          {' '}
                          as <span className="font-medium text-foreground">{session.user.email}</span>
                        </>
                      ) : null}
                      . It will get full access to your account.
                    </p>
                    <div className="rounded-md border px-4 py-2 font-mono text-2xl font-semibold tracking-widest text-foreground">
                      {signInCode ?? '\u00a0'}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      {/* Not "only if it matches": agents released before the code existed show
                          none, and those users would cancel a sign-in they started. */}
                      If the app you started signing in from shows a code, check that it matches
                      this one. If you didn&apos;t just start signing in, or someone sent you this
                      link, cancel.
                    </p>
                    <div className="flex w-full flex-col-reverse gap-2 sm:flex-row sm:justify-center">
                      <Button variant="outline" size="lg" onClick={handleCancel}>
                        Cancel
                      </Button>
                      <Button size="lg" onClick={handleAuthorize} disabled={!signInCode}>
                        Authorize
                      </Button>
                    </div>
                  </div>
                )}
                {status === 'redirecting' && (
                  <div className="flex flex-col items-center gap-3">
                    <Spinner />
                    <p className="text-sm text-muted-foreground">
                      Redirecting to the Comp AI agent...
                    </p>
                  </div>
                )}
                {status === 'success' && (
                  <div className="flex flex-col items-center gap-3">
                    <CheckmarkFilled size={24} className="text-green-500" />
                    <p className="text-sm text-muted-foreground">
                      You can close this tab and return to the Comp AI agent.
                    </p>
                  </div>
                )}
                {status === 'cancelled' && (
                  <p className="text-sm text-muted-foreground">
                    Nothing was shared. You can close this tab.
                  </p>
                )}
                {status === 'error' && <p className="text-sm text-destructive">{errorMessage}</p>}
              </div>
            </CardContent>
          </Card>
        </div>
      </main>
    </div>
  );
}
