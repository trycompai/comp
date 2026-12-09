'use client';

import { apiClient } from '@/lib/api-client';
import useSWR from 'swr';

export interface NovuSubscriber {
  subscriberId: string;
  subscriberHash: string | null;
}

export function useNovuSubscriber(orgId: string | null) {
  return useSWR(
    orgId ? ['/v1/notifications/subscriber', orgId] : null,
    async ([endpoint, organizationId]) => {
      const response = await apiClient.get<NovuSubscriber>(endpoint, organizationId);
      if (response.error || !response.data) {
        throw new Error(response.error ?? 'Failed to load notification subscriber');
      }
      return response.data;
    },
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );
}
