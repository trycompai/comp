import {
  ARM_MAX_PAGES,
  armResourceUrl,
  describeAzureError,
  isAzureSubscriptionId,
} from './azure-arm-url';
import { fetchAllPages } from './azure-service-adapter';
import { SqlDatabaseAdapter } from './sql-database.adapter';

const SUB = '11111111-2222-3333-4444-555555555555';
const START = `https://management.azure.com/subscriptions/${SUB}/providers/Microsoft.Sql/servers?api-version=1`;

function page(value: unknown[], nextLink?: string): Response {
  return new Response(JSON.stringify({ value, nextLink }), { status: 200 });
}

describe('Azure ARM request pinning', () => {
  let fetchMock: jest.SpiedFunction<typeof fetch>;

  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    'http://127.0.0.1/x',
    'http://169.254.169.254/metadata/identity/oauth2/token',
    'https://10.0.0.5/x',
    'https://evil.com/x',
    'https://management.azure.com.evil.com/x',
    'https://management.azure.com@evil.com/x',
    'http://management.azure.com/x',
  ])('does not follow nextLink %s and fails the unit', async (nextLink) => {
    fetchMock.mockResolvedValueOnce(page([1], nextLink));
    await expect(fetchAllPages<number>('tok', START)).rejects.toThrow(
      'outside Azure Resource Manager',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('follows an ARM nextLink and sends a timeout signal', async () => {
    fetchMock
      .mockResolvedValueOnce(page([1], `${START}&$skiptoken=a`))
      .mockResolvedValueOnce(page([2]));
    expect(await fetchAllPages<number>('tok', START)).toEqual([1, 2]);
    expect(fetchMock.mock.calls[1][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('stops on a self-referencing nextLink', async () => {
    fetchMock.mockResolvedValue(page([1], START));
    await fetchAllPages<number>('tok', START);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops at the page cap and reports the scan as incomplete', async () => {
    let n = 0;
    fetchMock.mockImplementation(async () =>
      page([n], `${START}&$skiptoken=${++n}`),
    );
    await expect(fetchAllPages<number>('tok', START)).rejects.toThrow(
      'scan incomplete',
    );
    expect(fetchMock).toHaveBeenCalledTimes(ARM_MAX_PAGES);
  });

  it('refuses a start URL outside ARM', async () => {
    await expect(
      fetchAllPages('tok', 'http://169.254.169.254/x'),
    ).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws a bounded error without the raw body', async () => {
    const raw = `<html>secret-internal-body ${'x'.repeat(5000)}</html>`;
    fetchMock.mockResolvedValueOnce(new Response(raw, { status: 500 }));
    const error = await fetchAllPages('tok', START).catch((e: Error) => e);
    expect(String(error)).not.toContain('secret-internal-body');
    expect(String(error)).toContain('500');
  });

  it('keeps the provider error code and message, truncated', async () => {
    const body = JSON.stringify({
      error: { code: 'AuthorizationFailed', message: 'm'.repeat(1000) },
      extra: 'leak',
    });
    const text = await describeAzureError(new Response(body, { status: 403 }));
    expect(text).toContain('403 AuthorizationFailed');
    expect(text).not.toContain('leak');
    expect(text.length).toBeLessThan(300);
  });

  it('skips response-derived ids that leave ARM', async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === START) {
        return page([
          { id: '@evil.com/x', name: 'a', properties: {} },
          { id: '//evil.com/x', name: 'b', properties: {} },
          { id: '/subscriptions/x//evil.com', name: 'c', properties: {} },
        ]);
      }
      return page([]);
    });
    await new SqlDatabaseAdapter().scan({
      accessToken: 'tok',
      subscriptionId: SUB,
    });
    for (const [input] of fetchMock.mock.calls) {
      expect(new URL(String(input)).origin).toBe(
        'https://management.azure.com',
      );
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('armResourceUrl / isAzureSubscriptionId', () => {
  it('builds ARM URLs only from absolute ARM paths', () => {
    expect(
      armResourceUrl({ resourceId: `/subscriptions/${SUB}/rg`, suffix: '/a' }),
    ).toBe(`https://management.azure.com/subscriptions/${SUB}/rg/a`);
    for (const resourceId of ['@evil.com', '//evil.com', 'evil', 5, null]) {
      expect(armResourceUrl({ resourceId, suffix: '/a' })).toBeNull();
    }
  });

  it('accepts only GUID subscription ids', () => {
    expect(isAzureSubscriptionId(SUB)).toBe(true);
    for (const v of ['sub-1', `${SUB}/../x`, `../${SUB}`, '', undefined]) {
      expect(isAzureSubscriptionId(v)).toBe(false);
    }
  });
});
