import { isAxiosError, type AxiosInstance } from 'axios';

/**
 * Hosts under a FleetDM label, but only when the label belongs to `ownerId`.
 * Label ids are shared by every tenant on the FleetDM instance, so a stored id
 * alone does not prove ownership. Our labels are named after the member or
 * organization they were created for; any other label yields no hosts.
 */
export async function getOwnedLabelHosts<THost = { id: number }>({
  fleet,
  labelId,
  ownerId,
}: {
  fleet: AxiosInstance;
  labelId: number | null;
  ownerId: string;
}): Promise<THost[]> {
  if (!labelId) return [];

  const labelName = await getLabelName({ fleet, labelId });
  if (labelName !== ownerId) return [];

  const hostsResponse = await fleet.get<{ hosts?: THost[] }>(`/labels/${labelId}/hosts`);
  return hostsResponse.data?.hosts ?? [];
}

/**
 * FleetDM answers 404 for a label id it does not have. A missing label owns no
 * hosts, so it resolves like a foreign one instead of failing the caller.
 */
async function getLabelName({
  fleet,
  labelId,
}: {
  fleet: AxiosInstance;
  labelId: number;
}): Promise<string | undefined> {
  try {
    const response = await fleet.get<{ label?: { name?: string } }>(`/labels/${labelId}`);
    return response.data?.label?.name;
  } catch (error) {
    if (isAxiosError(error) && error.response?.status === 404) return undefined;
    throw error;
  }
}
