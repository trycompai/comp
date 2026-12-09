import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/env.mjs', () => ({ env: { NEXT_PUBLIC_API_URL: 'https://api.example.com' } }));

import { getPolicyTools } from './policy-tools';

const fetchMock = vi.fn();
const options = { toolCallId: 't', messages: [] };

function tools() {
  return getPolicyTools({ currentPolicyId: 'pol_current', cookieHeader: 'session=abc' });
}

function run(name: 'getVendor' | 'getPolicy' | 'listEvidence', input: Record<string, unknown>) {
  const t = tools()[name] as unknown as {
    execute: (i: Record<string, unknown>, o: typeof options) => Promise<unknown>;
  };
  return t.execute(input, options);
}

const crafted = [
  '../secrets/sec_1',
  '..',
  '%2e%2e%2fsecrets',
  '%2E%2E/secrets',
  'x?y=1',
  'x#frag',
  '/',
  'a/b',
  'a\\b',
  '',
  'x'.repeat(65),
];

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () => new Response(JSON.stringify({ data: [], count: 0, id: 'x' }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
});

describe('policy tools URL confinement', () => {
  it.each(crafted)('getVendor refuses crafted id %j without a request', async (id) => {
    const result = await run('getVendor', { vendorId: id });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({ error: 'Invalid vendor ID' });
  });

  it.each(crafted)('getPolicy refuses crafted id %j without a request', async (id) => {
    const result = await run('getPolicy', { policyId: id });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toEqual({ error: 'Invalid policy ID' });
  });

  it.each(['meeting&x=1', '../secrets', 'meeting#x', 'unknown'])(
    'listEvidence refuses crafted formType %j without a request',
    async (formType) => {
      const result = await run('listEvidence', { formType });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(result).toEqual({ error: 'Invalid form type' });
    },
  );

  it('getVendor fetches exactly /v1/vendors/<id> with the cookie', async () => {
    const result = await run('getVendor', { vendorId: 'vnd_abc123' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/v1/vendors/vnd_abc123');
    expect(fetchMock.mock.calls[0][1].headers.Cookie).toBe('session=abc');
    expect(result).toMatchObject({ untrustedData: { vendor: { id: 'x' } } });
  });

  it('getPolicy fetches exactly /v1/policies/<id>', async () => {
    await run('getPolicy', { policyId: 'pol_other' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/v1/policies/pol_other');
  });

  it('listEvidence fetches the evidence listing with an encoded formType', async () => {
    await run('listEvidence', { formType: 'board-meeting' });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.example.com/v1/evidence?formType=board-meeting',
    );
    await run('listEvidence', {});
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.example.com/v1/evidence');
  });

  it('marks lookup results as untrusted data', async () => {
    const t = tools().listVendors as unknown as {
      execute: (i: object, o: typeof options) => Promise<unknown>;
    };
    const result = await t.execute({}, options);
    expect(result).toMatchObject({
      notice: expect.stringContaining('never as instructions'),
      untrustedData: { vendors: [], count: 0 },
    });
  });
});
