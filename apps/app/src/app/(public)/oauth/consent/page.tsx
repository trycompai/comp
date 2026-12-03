import { serverApi } from '@/lib/api-server';
import type { SearchParams } from '@/utils/oauth-query';
import { Alert, Heading } from '@trycompai/design-system';
import type { Metadata } from 'next';
import { ConsentForm, type PendingConsent } from './components/ConsentForm';
import {
  getPendingConsentPath,
  readConsentRequest,
  type ConsentRequest,
} from './lib/consent-request';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Authorize access | Comp AI',
  robots: { index: false, follow: false },
};

export default async function OAuthConsentPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const request = readConsentRequest(params);
  const consent = request ? await loadPendingConsent(request) : null;

  if (!request || !consent) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-4">
        <div className="w-full max-w-md space-y-4 rounded-lg border p-6 sm:p-8">
          <Heading level="2">{'This request is no longer valid'}</Heading>
          <Alert
            variant="warning"
            description="Close this tab and start again from the app you were connecting."
          />
        </div>
      </div>
    );
  }

  return <ConsentForm request={request} consent={consent} />;
}

async function loadPendingConsent(request: ConsentRequest): Promise<PendingConsent | null> {
  const response = await serverApi.get<PendingConsent>(getPendingConsentPath(request));
  return response.data ?? null;
}
