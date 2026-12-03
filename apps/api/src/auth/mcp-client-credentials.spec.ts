import {
  parseBasicClientCredentials,
  resolvePresentedClientCredentials,
} from './mcp-client-credentials';

function basicHeader({
  clientId,
  clientSecret,
  encode = true,
}: {
  clientId: string;
  clientSecret: string;
  encode?: boolean;
}): string {
  const id = encode ? encodeURIComponent(clientId) : clientId;
  const secret = encode ? encodeURIComponent(clientSecret) : clientSecret;
  return `Basic ${Buffer.from(`${id}:${secret}`, 'utf8').toString('base64')}`;
}

function headersWith(authorization: string): Headers {
  return new Headers({ authorization });
}

describe('parseBasicClientCredentials', () => {
  it('decodes an RFC 6749 §2.3.1 Basic credential', () => {
    const parsed = parseBasicClientCredentials({
      authorization: basicHeader({
        clientId: 'local-gram-client',
        clientSecret: 'secret:with colon',
      }),
    });

    expect(parsed).toEqual({
      clientId: 'local-gram-client',
      clientSecret: 'secret:with colon',
    });
  });

  it('keeps a raw + in the credentials as a plus', () => {
    // Real clients base64 a raw id:secret (curl -u, the MCP SDK); a form decoder
    // that turns + into a space here would break a secret like "another-1234567890"
    // with a + in it on every refresh.
    const authorization = `Basic ${Buffer.from('client:another+1234567890', 'utf8').toString('base64')}`;

    const parsed = parseBasicClientCredentials({ authorization });

    expect(parsed).toEqual({
      clientId: 'client',
      clientSecret: 'another+1234567890',
    });
  });

  it('decodes a %2B-encoded plus back to +', () => {
    const parsed = parseBasicClientCredentials({
      authorization: basicHeader({
        clientId: 'client',
        clientSecret: 'an+other',
      }),
    });

    expect(parsed?.clientSecret).toBe('an+other');
  });

  it('keeps only the first colon as the separator', () => {
    const parsed = parseBasicClientCredentials({
      authorization: basicHeader({
        clientId: 'client',
        clientSecret: 'a:b:c',
        encode: false,
      }),
    });

    expect(parsed?.clientSecret).toBe('a:b:c');
  });

  it.each([
    ['there is no header', null],
    ['the scheme is not Basic', 'Bearer abc'],
    [
      'the base64 has no separator',
      `Basic ${Buffer.from('clientonly').toString('base64')}`,
    ],
    ['the id is empty', `Basic ${Buffer.from(':secret').toString('base64')}`],
    [
      'the secret is empty',
      `Basic ${Buffer.from('client:').toString('base64')}`,
    ],
    [
      'a half is malformed percent-encoding',
      `Basic ${Buffer.from('cli%ZZent:secret').toString('base64')}`,
    ],
  ])('returns null when %s', (_label, authorization) => {
    expect(parseBasicClientCredentials({ authorization })).toBeNull();
  });
});

describe('resolvePresentedClientCredentials', () => {
  it('takes the client from the Basic header when the body repeats it', () => {
    expect(
      resolvePresentedClientCredentials({
        headers: headersWith(
          basicHeader({ clientId: 'client', clientSecret: 'secret' }),
        ),
        body: { client_id: 'client', client_secret: 'secret' },
      }),
    ).toEqual({ clientId: 'client', clientSecret: 'secret', conflict: false });
  });

  it('takes the client from the Basic header alone (no body client_id)', () => {
    // The standard confidential-client refresh: credential in the header only.
    expect(
      resolvePresentedClientCredentials({
        headers: headersWith(
          basicHeader({ clientId: 'client', clientSecret: 'secret' }),
        ),
        body: { grant_type: 'refresh_token', refresh_token: 'rt' },
      }),
    ).toEqual({ clientId: 'client', clientSecret: 'secret', conflict: false });
  });

  it('falls back to the body when there is no Basic header', () => {
    expect(
      resolvePresentedClientCredentials({
        headers: new Headers(),
        body: { client_id: 'client', client_secret: 'secret' },
      }),
    ).toEqual({ clientId: 'client', clientSecret: 'secret', conflict: false });
  });

  it('reports a body client_id that names another client than the header', () => {
    expect(
      resolvePresentedClientCredentials({
        headers: headersWith(
          basicHeader({ clientId: 'client', clientSecret: 'secret' }),
        ),
        body: { client_id: 'other-client' },
      }),
    ).toEqual({
      clientId: 'client',
      clientSecret: 'secret',
      conflict: true,
    });
  });

  it('has no client when neither place names one', () => {
    expect(
      resolvePresentedClientCredentials({
        headers: new Headers(),
        body: { grant_type: 'refresh_token' },
      }),
    ).toEqual({ clientId: null, clientSecret: null, conflict: false });
  });

  it('treats an empty body client_id as absent', () => {
    expect(
      resolvePresentedClientCredentials({
        headers: new Headers(),
        body: { client_id: '', client_secret: '' },
      }),
    ).toEqual({ clientId: null, clientSecret: null, conflict: false });
  });
});
