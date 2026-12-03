import { createHash } from 'node:crypto';

/**
 * A magic link is good for an hour, so a rolling 1.6→1.7 deploy always has some
 * in flight. 1.6 keyed the verification row by the bare token hash and stored
 * `{email, name?}`; 1.7 keys it by `magic-link:<hash>` and parses
 * `{type: "magic-link", email, name?}` strictly — these pin the adoption that
 * keeps the 1.6 ones working.
 */

const findFirst = jest.fn();
const updateMany = jest.fn();

jest.mock('@db', () => ({
  db: {
    verification: {
      findFirst: (...args: unknown[]) => findFirst(...args),
      updateMany: (...args: unknown[]) => updateMany(...args),
    },
  },
}));

import {
  MAGIC_LINK_VERIFY_PATH,
  adoptLegacyMagicLink,
  adoptLegacyMagicLinkVerification,
  hashMagicLinkToken,
  magicLinkIdentifiers,
  toCurrentMagicLinkValue,
} from './magic-link-compat';

/** A row exactly as 1.6 wrote it: bare hash, `{email, name}` value. */
const LEGACY_VALUE = JSON.stringify({
  email: 'worker@acme.test',
  name: 'A Worker',
});

const TOKEN = 'tok_minted_on_a_1_6_pod';

beforeEach(() => {
  findFirst.mockReset();
  updateMany.mockReset();
});

describe('hashMagicLinkToken', () => {
  it("is better-auth's defaultKeyHasher: base64url SHA-256, unpadded", () => {
    expect(hashMagicLinkToken(TOKEN)).toBe(
      createHash('sha256').update(TOKEN).digest('base64url'),
    );
    expect(hashMagicLinkToken(TOKEN)).not.toContain('=');
    expect(hashMagicLinkToken(TOKEN)).not.toContain('+');
    expect(hashMagicLinkToken(TOKEN)).not.toContain('/');
  });
});

describe('magicLinkIdentifiers', () => {
  it('prefixes the hash for 1.7 and leaves it bare for 1.6', () => {
    const hash = hashMagicLinkToken(TOKEN);

    expect(magicLinkIdentifiers(TOKEN)).toEqual({
      current: `magic-link:${hash}`,
      legacy: hash,
    });
  });
});

describe('adoptLegacyMagicLinkVerification', () => {
  it('adopts a 1.6 row: 1.7 identifier AND 1.7 value shape', async () => {
    // First lookup: the 1.7 identifier, absent. Second: the bare hash, present.
    findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ver_1', value: LEGACY_VALUE });
    updateMany.mockResolvedValue({ count: 1 });

    await expect(
      adoptLegacyMagicLinkVerification({ token: TOKEN }),
    ).resolves.toBe('adopted');

    expect(updateMany).toHaveBeenCalledWith({
      // Guarded on the legacy identifier too, so a row another verify already
      // re-keyed is left alone.
      where: {
        id: 'ver_1',
        identifier: magicLinkIdentifiers(TOKEN).legacy,
      },
      data: {
        identifier: magicLinkIdentifiers(TOKEN).current,
        value: JSON.stringify({
          type: 'magic-link',
          email: 'worker@acme.test',
          name: 'A Worker',
        }),
      },
    });
  });

  it('re-key with updateMany, so a row consumed by a racing verify is a no-op', async () => {
    // `update` would throw P2025 out of the before hook and turn the ordinary
    // "invalid link" into a 500 for whichever request lost the race.
    findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ver_1', value: LEGACY_VALUE });
    updateMany.mockResolvedValue({ count: 0 });

    await expect(
      adoptLegacyMagicLinkVerification({ token: TOKEN }),
    ).resolves.toBe('adopted');

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'ver_1', identifier: expect.any(String) },
      }),
    );
  });

  it('never touches the expiry — the link keeps its remaining life', async () => {
    findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ver_1', value: LEGACY_VALUE });
    updateMany.mockResolvedValue({ count: 1 });

    await adoptLegacyMagicLinkVerification({ token: TOKEN });

    const [{ data }] = updateMany.mock.calls[0] as [{ data: object }];
    expect(Object.keys(data).sort()).toEqual(['identifier', 'value']);
  });

  it('only considers a legacy row that has not expired', async () => {
    findFirst.mockResolvedValue(null);

    await adoptLegacyMagicLinkVerification({ token: TOKEN });

    const legacyWhere = (findFirst.mock.calls[1] as [{ where: object }])[0]
      .where;
    expect(legacyWhere).toMatchObject({
      identifier: magicLinkIdentifiers(TOKEN).legacy,
      expiresAt: { gt: expect.any(Date) },
    });
  });

  it('leaves a value that is not the 1.6 shape alone, rather than inventing a user', async () => {
    findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ver_1', value: 'not json' });
    updateMany.mockResolvedValue({ count: 1 });

    await expect(
      adoptLegacyMagicLinkVerification({ token: TOKEN }),
    ).resolves.toBe('absent');

    expect(updateMany).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid JSON', 'not json'],
    [
      'an already-typed 1.7 value',
      JSON.stringify({ type: 'magic-link', email: 'worker@acme.test' }),
    ],
    [
      'a value 1.6 never wrote',
      JSON.stringify({ email: 'worker@acme.test', callbackURL: '/x' }),
    ],
  ])('writes nothing for %s', async (_label, value) => {
    // Another purpose's row must not be moved into the magic-link namespace.
    findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ver_1', value });

    await expect(
      adoptLegacyMagicLinkVerification({ token: TOKEN }),
    ).resolves.toBe('absent');

    expect(updateMany).not.toHaveBeenCalled();
  });

  it('leaves a 1.7 row alone', async () => {
    findFirst.mockResolvedValueOnce({ id: 'ver_1' });

    await expect(
      adoptLegacyMagicLinkVerification({ token: TOKEN }),
    ).resolves.toBe('current');

    expect(findFirst).toHaveBeenCalledTimes(1);
    expect(updateMany).not.toHaveBeenCalled();
  });

  it('does nothing for a token with no row at all', async () => {
    findFirst.mockResolvedValue(null);

    await expect(
      adoptLegacyMagicLinkVerification({ token: TOKEN }),
    ).resolves.toBe('absent');

    expect(updateMany).not.toHaveBeenCalled();
  });
});

describe('adoptLegacyMagicLink', () => {
  it('adopts on the verify path', async () => {
    findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'ver_1', value: LEGACY_VALUE });
    updateMany.mockResolvedValue({ count: 1 });

    await adoptLegacyMagicLink({
      path: MAGIC_LINK_VERIFY_PATH,
      query: { token: TOKEN },
    });

    expect(updateMany).toHaveBeenCalledTimes(1);
  });

  it('does nothing on any other path', async () => {
    await adoptLegacyMagicLink({
      path: '/sign-in/email',
      query: { token: TOKEN },
    });

    expect(findFirst).not.toHaveBeenCalled();
  });

  it('does nothing without a token in the query', async () => {
    await adoptLegacyMagicLink({ path: MAGIC_LINK_VERIFY_PATH, query: {} });
    await adoptLegacyMagicLink({ path: MAGIC_LINK_VERIFY_PATH });

    expect(findFirst).not.toHaveBeenCalled();
  });
});

describe('toCurrentMagicLinkValue', () => {
  it('adds the strict `type` discriminator 1.7 requires', () => {
    expect(toCurrentMagicLinkValue('{"email":"a@b.test"}')).toBe(
      JSON.stringify({ type: 'magic-link', email: 'a@b.test' }),
    );
  });

  it('keeps an optional name', () => {
    expect(toCurrentMagicLinkValue('{"email":"a@b.test","name":"N"}')).toBe(
      JSON.stringify({ type: 'magic-link', email: 'a@b.test', name: 'N' }),
    );
  });

  it('is a no-op for a 1.7 value', () => {
    expect(
      toCurrentMagicLinkValue(
        JSON.stringify({ type: 'magic-link', email: 'a@b.test' }),
      ),
    ).toBeNull();
  });

  it.each([
    'not json',
    '[]',
    'null',
    '{"name":"no email"}',
    '{"email":""}',
    '{"email":"a@b.test","name":7}',
    // 1.6 never wrote another key, so a row carrying one is not a row this
    // module can vouch for.
    '{"email":"a@b.test","callbackURL":"/x"}',
  ])('refuses to rewrite %s', (value) => {
    expect(toCurrentMagicLinkValue(value)).toBeNull();
  });
});
