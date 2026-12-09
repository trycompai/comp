import type { AzureApiStep } from './azure-ai-remediation.prompt';
import {
  armRequestUrl,
  asyncPollUrlProblem,
  executeAzurePlanSteps,
} from './azure-command-executor';
import { azureCreatedResourceUrls } from './http-rollback-guard';

const SUB = '11111111-1111-1111-1111-111111111111';
const scope = { subscriptionIds: new Set([SUB]) };
const RG_URL = `https://management.azure.com/subscriptions/${SUB}/resourcegroups/compai-security?api-version=2021-04-01`;
const POLL = 'https://management.azure.com/operations/op-1?api-version=2021-04-01';

const createRg: AzureApiStep = {
  method: 'PUT',
  url: RG_URL,
  body: { location: 'eastus' },
  purpose: 'Create the compai-security resource group',
};

const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(status === 204 ? null : JSON.stringify(body), {
    status,
    headers,
  });

describe('executeAzurePlanSteps', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    jest
      .spyOn(global, 'setTimeout')
      .mockImplementation(((fn: () => void) => {
        fn();
        return 0;
      }) as unknown as typeof setTimeout);
    fetchMock = jest.spyOn(global, 'fetch');
  });

  afterEach(() => jest.restoreAllMocks());

  /** GET preflight → 404, PUT → 202 with `pollUrl`, poll → `pollAnswer`. */
  function mockAsyncCreate(pollUrl: string, pollAnswer?: Response) {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === pollUrl) return pollAnswer ?? json(200, { status: 'Succeeded' });
      if (init?.method === 'GET') return json(404, { error: 'NotFound' });
      return json(202, null, { 'Azure-AsyncOperation': pollUrl });
    });
  }

  it('keeps rollback for a resource it created through the async (202) path', async () => {
    mockAsyncCreate(POLL);

    const result = await executeAzurePlanSteps({
      steps: [createRg],
      accessToken: 'token',
      phase: 'fix',
      scope,
    });

    expect(result.error).toBeUndefined();
    expect(result.results[0]).toMatchObject({ success: true, created: true });
    expect(result.createdResources).toHaveLength(1);
    expect(azureCreatedResourceUrls(result.results)).toEqual([
      RG_URL.split('?')[0],
    ]);
  });

  it('does not count a PUT on a resource that already existed as created', async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url === POLL) return json(200, { status: 'Succeeded' });
      if (init?.method === 'GET') return json(200, { name: 'compai-security' });
      return json(202, null, { 'Azure-AsyncOperation': POLL });
    });

    const result = await executeAzurePlanSteps({
      steps: [createRg],
      accessToken: 'token',
      phase: 'fix',
      scope,
    });

    expect(result.results[0].success).toBe(true);
    expect(result.results[0].created).toBeUndefined();
    expect(result.createdResources).toEqual([]);
    expect(azureCreatedResourceUrls(result.results)).toEqual([]);
  });

  it.each([
    'https://graph.microsoft.com/v1.0/operations/op-1',
    'https://attacker.example/op',
    'http://management.azure.com/operations/op-1',
    'https://management.azure.com:8443/operations/op-1',
  ])('does not poll (or send the token to) %s', async (pollUrl) => {
    mockAsyncCreate(pollUrl);

    const result = await executeAzurePlanSteps({
      steps: [createRg],
      accessToken: 'token',
      phase: 'fix',
      scope,
    });

    expect(result.results[0].success).toBe(false);
    expect(result.results[0].error).toMatch(/Async poll URL/);
    expect(fetchMock.mock.calls.map(([url]) => url)).not.toContain(pollUrl);
  });

  it('polls ARM operation URLs with GET', async () => {
    mockAsyncCreate(POLL);
    await executeAzurePlanSteps({
      steps: [createRg],
      accessToken: 'token',
      phase: 'fix',
      scope,
    });
    const poll = fetchMock.mock.calls.find(([url]) => url === POLL);
    expect(poll?.[1]).toMatchObject({ method: 'GET' });
  });

  it.each([
    RG_URL.replace('management.azure.com', 'management.azure.com:8443'),
    RG_URL.replace('management.azure.com', 'user:pass@management.azure.com'),
  ])('sends no request for %s', async (url) => {
    const result = await executeAzurePlanSteps({
      steps: [{ method: 'GET', url, purpose: 'Read the resource group' }],
      accessToken: 'token',
      phase: 'read',
      scope,
    });

    expect(result.results[0].success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends the step path and query to the ARM origin', async () => {
    fetchMock.mockResolvedValue(json(200, { name: 'compai-security' }));

    await executeAzurePlanSteps({
      steps: [
        {
          method: 'GET',
          url: RG_URL,
          queryParams: { $expand: 'tags' },
          purpose: 'Read the resource group',
        },
      ],
      accessToken: 'token',
      phase: 'read',
      scope,
    });

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${RG_URL}&%24expand=tags`,
    ]);
  });
});

describe('armRequestUrl', () => {
  it('keeps the ARM host, the path and the query', () => {
    expect(armRequestUrl(new URL(RG_URL))).toBe(RG_URL);
    expect(
      armRequestUrl(
        new URL(
          `https://management.azure.com/subscriptions/${SUB}/resourceGroups/a%20b?$filter=name eq 'x'`,
        ),
      ),
    ).toBe(
      `https://management.azure.com/subscriptions/${SUB}/resourceGroups/a%20b?%24filter=name%20eq%20'x'`,
    );
  });

  it('never changes the host', () => {
    const url = armRequestUrl(
      new URL('https://management.azure.com//example.com/a%2F..%2Fb?x=1#y'),
    );
    expect(new URL(url).host).toBe('management.azure.com');
    expect(url).toBe(
      'https://management.azure.com//example.com/a%2F..%2Fb?x=1',
    );
  });
});

describe('asyncPollUrlProblem', () => {
  it('allows only https://management.azure.com', () => {
    expect(asyncPollUrlProblem(POLL)).toBeNull();
    expect(asyncPollUrlProblem('not a url')).toMatch(/malformed/);
    expect(
      asyncPollUrlProblem('https://user:pw@management.azure.com/op'),
    ).toMatch(/must be https/);
  });
});
