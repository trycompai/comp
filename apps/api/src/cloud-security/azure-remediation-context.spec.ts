import { logWriteAccess } from './azure-remediation-context';

jest.mock('@db', () => ({ db: {} }));

describe('logWriteAccess', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(null, { status: 403 }));
  });

  afterEach(() => fetchMock.mockRestore());

  it('never sends a request for a subscription id that is not a GUID', async () => {
    await logWriteAccess({
      accessToken: 'tok',
      subscriptionId: 'x/../../providers/evil?',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('checks permissions on the ARM host for a valid subscription id', async () => {
    const subscriptionId = '0b1f6471-1bf0-4dda-aec3-cb9272f09590';
    await logWriteAccess({ accessToken: 'tok', subscriptionId });
    expect(fetchMock).toHaveBeenCalledWith(
      `https://management.azure.com/subscriptions/${subscriptionId}/providers/Microsoft.Authorization/permissions?api-version=2022-04-01`,
      { headers: { Authorization: 'Bearer tok' } },
    );
  });
});
