import { serverApi } from '@/lib/api-server';
import { auth } from '@/utils/auth';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { resolveInviteRedirect, type InviteRedirectInput } from './invite/invite-redirect';

export default async function Layout({ children }: { children: React.ReactNode }) {
  const hdrs = await headers();
  const session = await auth.api.getSession({
    headers: hdrs,
  });

  if (!session) {
    return redirect('/auth');
  }

  const meRes = await serverApi.get<InviteRedirectInput>('/v1/auth/me');
  const target = resolveInviteRedirect({
    me: meRes.data,
    path: hdrs.get('x-pathname') || hdrs.get('referer') || '',
  });

  if (target) {
    return redirect(target);
  }

  return <>{children}</>;
}
