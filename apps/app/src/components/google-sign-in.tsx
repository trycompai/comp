'use client';

import { authClient } from '@/utils/auth-client';
import { buildAuthCallbackUrl } from '@/utils/auth-callback';
import { Button } from '@trycompai/ui/button';
import { Icons } from '@trycompai/ui/icons';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';

interface GoogleSignInProps {
  inviteCode?: string;
  redirectTo?: string;
  /** API path that resumes a pending OAuth authorization after sign-in. */
  oauthResumePath?: string;
}

export function GoogleSignIn({ inviteCode, redirectTo, oauthResumePath }: GoogleSignInProps) {
  const [isLoading, setLoading] = useState(false);

  const handleSignIn = async () => {
    setLoading(true);

    const callbackURL = oauthResumePath ?? buildAuthCallbackUrl({ inviteCode, redirectTo });

    await authClient.signIn.social({
      provider: 'google',
      callbackURL,
    });
  };

  return (
    <Button
      onClick={handleSignIn}
      className="w-full h-11 font-medium"
      variant="outline"
      disabled={isLoading}
    >
      {isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : (
        <>
          <Icons.Google className="h-4 w-4" />
          Continue with Google
        </>
      )}
    </Button>
  );
}
