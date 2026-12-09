import { redirect } from 'next/navigation';

interface PageProps {
  searchParams: Promise<{ email?: string; token?: string }>;
}

/**
 * Legacy entry point. It only forwards a token the caller already holds (from an
 * email) to the preferences page, which verifies it. This page is unauthenticated,
 * so it must never derive a token itself.
 */
export default async function UnsubscribePage({ searchParams }: PageProps) {
  const { email, token } = await searchParams;

  if (typeof email !== 'string' || typeof token !== 'string' || !email || !token) {
    redirect('/');
  }

  const params = new URLSearchParams({ email, token });
  redirect(`/unsubscribe/preferences?${params.toString()}`);
}
