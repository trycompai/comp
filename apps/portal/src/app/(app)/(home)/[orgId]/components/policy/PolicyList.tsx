'use client';

import type { PortalMember, PortalPolicy } from '@/lib/portal-policy-types';
import { PolicyContainer } from './PolicyContainer';

interface PolicyListProps {
  policies: PortalPolicy[];
  member: PortalMember;
}

export function PolicyList({ policies, member }: PolicyListProps) {
  return <PolicyContainer policies={policies} member={member} />;
}
