import { AxiosError, AxiosHeaders, type AxiosInstance } from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { getOwnedLabelHosts } from './fleet-label-hosts';

function fleetError(status: number) {
  return new AxiosError(
    `Request failed with status code ${status}`,
    undefined,
    undefined,
    undefined,
    {
      status,
      statusText: '',
      data: {},
      headers: {},
      config: { headers: new AxiosHeaders() },
    },
  );
}

/** FleetDM stand-in for label 7: named `label`, or failing with that HTTP status. */
function fleetStub(label: string | number) {
  const get = vi.fn(async (path: string) => {
    if (path === '/labels/7') {
      if (typeof label === 'number') throw fleetError(label);
      return { data: { label: { name: label } } };
    }
    if (path === '/labels/7/hosts') return { data: { hosts: [{ id: 100 }] } };
    throw new Error(`unexpected fleet path: ${path}`);
  });
  return { fleet: { get } as unknown as AxiosInstance, get };
}

describe('getOwnedLabelHosts', () => {
  it('returns the hosts of a label named after the owner', async () => {
    const { fleet } = fleetStub('mem_owner');

    const hosts = await getOwnedLabelHosts({ fleet, labelId: 7, ownerId: 'mem_owner' });

    expect(hosts).toEqual([{ id: 100 }]);
  });

  it('returns no hosts for a label that belongs to someone else', async () => {
    const { fleet, get } = fleetStub('org_other');

    const hosts = await getOwnedLabelHosts({ fleet, labelId: 7, ownerId: 'mem_owner' });

    expect(hosts).toEqual([]);
    expect(get).not.toHaveBeenCalledWith('/labels/7/hosts');
  });

  // A stale stored id must not break the portal home page or the policies route.
  it('returns no hosts for a label FleetDM no longer has', async () => {
    const { fleet, get } = fleetStub(404);

    const hosts = await getOwnedLabelHosts({ fleet, labelId: 7, ownerId: 'mem_owner' });

    expect(hosts).toEqual([]);
    expect(get).not.toHaveBeenCalledWith('/labels/7/hosts');
  });

  it('still throws when FleetDM fails for any other reason', async () => {
    const { fleet, get } = fleetStub(500);

    await expect(
      getOwnedLabelHosts({ fleet, labelId: 7, ownerId: 'mem_owner' }),
    ).rejects.toBeInstanceOf(AxiosError);
    expect(get).not.toHaveBeenCalledWith('/labels/7/hosts');
  });

  it('makes no request when there is no label', async () => {
    const { fleet, get } = fleetStub('mem_owner');

    expect(await getOwnedLabelHosts({ fleet, labelId: null, ownerId: 'mem_owner' })).toEqual([]);
    expect(get).not.toHaveBeenCalled();
  });
});
