import axios from 'axios';
import { FleetService } from './fleet.service';

jest.mock('axios');

const mockedAxios = axios as jest.Mocked<typeof axios>;
const actualAxios = jest.requireActual<typeof axios>('axios');

/** FleetDM stand-in: label 7 belongs to `mem_owner`, label 1 is a built-in. */
const LABEL_NAMES: Record<number, string> = { 1: 'All Hosts', 7: 'mem_owner' };
/** Label 9 was deleted, so FleetDM 404s it; looking up label 5 hits a 500. */
const LABEL_ERRORS: Record<number, number> = { 5: 500, 9: 404 };

function fleetError(status: number) {
  return new actualAxios.AxiosError(
    `Request failed with status code ${status}`,
    undefined,
    undefined,
    undefined,
    {
      status,
      statusText: '',
      data: {},
      headers: {},
      config: { headers: new actualAxios.AxiosHeaders() },
    },
  );
}

function createService() {
  const get = jest.fn(async (path: string) => {
    const labelMatch = /^\/labels\/(\d+)$/.exec(path);
    if (labelMatch) {
      const labelId = Number(labelMatch[1]);
      if (LABEL_ERRORS[labelId]) throw fleetError(LABEL_ERRORS[labelId]);
      return { data: { label: { name: LABEL_NAMES[labelId] } } };
    }
    if (/^\/labels\/\d+\/hosts$/.test(path)) {
      return { data: { hosts: [{ id: 100 }, { id: 200 }] } };
    }
    throw new Error(`unexpected fleet path: ${path}`);
  });
  const remove = jest.fn(async () => ({}));
  mockedAxios.create.mockReturnValue({
    get,
    delete: remove,
    interceptors: {
      request: { use: jest.fn() },
      response: { use: jest.fn() },
    },
  } as unknown as ReturnType<typeof axios.create>);
  // `jest.mock('axios')` stubs this too; the service needs the real check.
  mockedAxios.isAxiosError.mockImplementation(actualAxios.isAxiosError);
  return { service: new FleetService(), get, remove };
}

describe('FleetService label ownership', () => {
  it('returns the hosts of a label named after the owner', async () => {
    const { service } = createService();

    const result = await service.getHostsByLabel({
      labelId: 7,
      ownerId: 'mem_owner',
    });

    expect(result.hosts).toEqual([{ id: 100 }, { id: 200 }]);
  });

  it('returns no hosts for a label that belongs to someone else', async () => {
    const { service, get } = createService();

    const result = await service.getHostsByLabel({
      labelId: 7,
      ownerId: 'mem_attacker',
    });

    expect(result.hosts).toEqual([]);
    expect(get).not.toHaveBeenCalledWith('/labels/7/hosts');
  });

  it('deletes nothing when the label is not owned by the caller', async () => {
    const { service, remove } = createService();

    const result = await service.removeHostsByLabel({
      fleetDmLabelId: 1,
      ownerId: 'mem_attacker',
    });

    expect(result).toEqual({ deletedCount: 0, failedCount: 0, hostIds: [] });
    expect(remove).not.toHaveBeenCalled();
  });

  it('deletes the hosts of a label the caller owns', async () => {
    const { service, remove } = createService();

    const result = await service.removeHostsByLabel({
      fleetDmLabelId: 7,
      ownerId: 'mem_owner',
    });

    expect(result.deletedCount).toBe(2);
    expect(remove).toHaveBeenCalledWith('/hosts/100');
    expect(remove).toHaveBeenCalledWith('/hosts/200');
  });
});

// A member whose stored label was deleted in FleetDM must not break the org
// device listing, fleet compliance, or unlink-device (which can then clear it).
describe('FleetService labels FleetDM no longer has', () => {
  it('returns no hosts for a label FleetDM 404s', async () => {
    const { service, get } = createService();

    const result = await service.getHostsByLabel({
      labelId: 9,
      ownerId: 'mem_owner',
    });

    expect(result.hosts).toEqual([]);
    expect(get).not.toHaveBeenCalledWith('/labels/9/hosts');
  });

  it('deletes nothing, and reports nothing failed, for a label FleetDM 404s', async () => {
    const { service, remove } = createService();

    const result = await service.removeHostsByLabel({
      fleetDmLabelId: 9,
      ownerId: 'mem_owner',
    });

    expect(result).toEqual({ deletedCount: 0, failedCount: 0, hostIds: [] });
    expect(remove).not.toHaveBeenCalled();
  });

  it('still throws when the label lookup fails for any other reason', async () => {
    const { service, get } = createService();

    await expect(
      service.getHostsByLabel({ labelId: 5, ownerId: 'mem_owner' }),
    ).rejects.toThrow('Failed to fetch hosts for label 5');
    expect(get).not.toHaveBeenCalledWith('/labels/5/hosts');
  });

  it('deletes nothing when the label lookup fails for any other reason', async () => {
    const { service, remove } = createService();

    await expect(
      service.removeHostsByLabel({ fleetDmLabelId: 5, ownerId: 'mem_owner' }),
    ).rejects.toThrow();
    expect(remove).not.toHaveBeenCalled();
  });
});
