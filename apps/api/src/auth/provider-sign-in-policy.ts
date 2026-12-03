import { Logger } from '@nestjs/common';
import { github, google, microsoft } from 'better-auth/social-providers';
import type {
  GithubOptions,
  GoogleOptions,
  MicrosoftOptions,
} from 'better-auth/social-providers';
import type { MicrosoftAdoptionOutcome } from './microsoft-account-id';
import { adoptMicrosoftAccountId } from './microsoft-account-id';

const logger = new Logger('ProviderSignInPolicy');

/** Social providers whose sign-in must prove the email address. */
export type LinkedProviderId = 'google' | 'github' | 'microsoft';

/**
 * Subset of the profile a provider's `getUserInfo` returns that this policy
 * reads. Kept structural so the wrapper stays assignable to the provider's
 * own `getUserInfo` signature.
 */
export type ProviderUserInfo = {
  user: {
    id?: string | number;
    email?: unknown;
    emailVerified?: unknown;
    [key: string]: unknown;
  };
  data: unknown;
};

/**
 * Resolve the email of the User already linked to `(providerId, accountId)`,
 * or `null` when no Account row exists. Injected so this policy — and its
 * spec — never touches Prisma.
 */
export type FindLinkedAccount = (params: {
  providerId: LinkedProviderId;
  providerAccountId: string;
}) => Promise<{ email: string } | null>;

/**
 * Add the 1.7 `oid` alias beside a Microsoft sign-in's 1.6 `sub` row. Injected
 * so this policy stays out of Prisma; the default is the real adopter.
 */
export type AdoptMicrosoftAccountId = (params: {
  profile: unknown;
}) => Promise<MicrosoftAdoptionOutcome>;

const adoptMicrosoftAccountIdInDatabase: AdoptMicrosoftAccountId = ({
  profile,
}) => adoptMicrosoftAccountId({ providerId: 'microsoft', profile });

/**
 * The raw claims that name the account a sign-in is keyed on. 1.6's providers
 * returned it as `user.id`; 1.7 leaves `user.id` out and derives the key from
 * the profile (`accountSubject`), so the claim is what has to be read here.
 * Microsoft lists the 1.7 key first and the 1.6 key second: during the rolling
 * deploy a row can exist under either.
 */
const ACCOUNT_SUBJECT_CLAIMS: Record<LinkedProviderId, readonly string[]> = {
  google: ['sub'],
  github: ['id'],
  microsoft: ['oid', 'sub'],
};

function subjectValue(value: unknown): string | null {
  if (typeof value === 'string') return value.length > 0 ? value : null;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function readClaim(source: unknown, key: string): unknown {
  if (typeof source !== 'object' || source === null) return undefined;
  return Reflect.get(source, key);
}

/**
 * Every `(providerId, accountId)` key this sign-in could resolve an Account
 * row by, in the order they should be checked. Empty means the provider did
 * not describe an identity at all.
 */
export function accountSubjectIds({
  providerId,
  userInfo,
}: {
  providerId: LinkedProviderId;
  userInfo: ProviderUserInfo;
}): string[] {
  const ids: string[] = [];
  for (const claim of ACCOUNT_SUBJECT_CLAIMS[providerId]) {
    const value = subjectValue(readClaim(userInfo.data, claim));
    if (value !== null && !ids.includes(value)) ids.push(value);
  }
  // A provider implementation that still reports the key on `user.id` (the 1.6
  // contract) must keep working.
  const legacyId = subjectValue(userInfo.user.id);
  if (legacyId !== null && !ids.includes(legacyId)) ids.push(legacyId);
  return ids;
}

function normalizeEmail(email: unknown): string | null {
  if (typeof email !== 'string') return null;
  const trimmed = email.trim();
  return trimmed ? trimmed.toLowerCase() : null;
}

/**
 * Wrap a provider's stock `getUserInfo` so a linked Account can only sign in
 * when the provider asserts a verified email AND that email still matches the
 * user the Account is linked to.
 *
 * better-auth's `handleOAuthUserInfo` signs in as the linked Account's user
 * without any email or `emailVerified` check once a
 * `(providerId, accountId)` row exists — the checks it does perform only
 * gate *new* links. This wrapper closes that hole for links that already
 * exist. See ./account-linking-policy.ts for the new-link side.
 */
export function withProvenEmail<TToken, TUserInfo extends ProviderUserInfo>({
  providerId,
  stockGetUserInfo,
  findLinkedAccount,
}: {
  providerId: LinkedProviderId;
  stockGetUserInfo: (token: TToken) => Promise<TUserInfo | null>;
  findLinkedAccount: FindLinkedAccount;
}): (token: TToken) => Promise<TUserInfo | null> {
  return async (token) => {
    const userInfo = await stockGetUserInfo(token);
    if (!userInfo?.user) return null;

    const { user } = userInfo;
    if (user.emailVerified !== true) {
      logger.warn(
        `Refused ${providerId} sign-in: the provider did not assert a verified email`,
      );
      return null;
    }

    const providerAccountIds = accountSubjectIds({ providerId, userInfo });
    if (providerAccountIds.length === 0) return null;

    const providerEmail = normalizeEmail(user.email);
    for (const providerAccountId of providerAccountIds) {
      const linked = await findLinkedAccount({ providerId, providerAccountId });
      if (!linked) continue;

      const linkedEmail = normalizeEmail(linked.email);
      if (!providerEmail || providerEmail !== linkedEmail) {
        logger.warn(
          `Refused ${providerId} sign-in: the linked account belongs to a different email`,
        );
        return null;
      }
    }

    return userInfo;
  };
}

/**
 * Run the Microsoft `oid` alias adoption on a profile that passed the email
 * proof, before better-auth looks the Account up. A cross-user `oid` row throws
 * out of here, which fails the sign-in.
 */
export function withMicrosoftAccountAdoption<
  TToken,
  TUserInfo extends ProviderUserInfo,
>({
  getUserInfo,
  adoptAccountId,
}: {
  getUserInfo: (token: TToken) => Promise<TUserInfo | null>;
  adoptAccountId: AdoptMicrosoftAccountId;
}): (token: TToken) => Promise<TUserInfo | null> {
  return async (token) => {
    const userInfo = await getUserInfo(token);
    if (!userInfo) return null;
    await adoptAccountId({ profile: userInfo.data });
    return userInfo;
  };
}

/**
 * Stock behaviour has to survive the override: better-auth's provider does
 * `if (options.getUserInfo) return options.getUserInfo(token)`, so the
 * override must build its own stock instance from the same options *without*
 * `getUserInfo` and delegate to that.
 */
export function hardenGoogleProviderOptions({
  options,
  findLinkedAccount,
}: {
  options: Omit<GoogleOptions, 'getUserInfo'>;
  findLinkedAccount: FindLinkedAccount;
}): GoogleOptions {
  const stock = google(options);
  return {
    ...options,
    getUserInfo: withProvenEmail({
      providerId: 'google',
      stockGetUserInfo: (token) => stock.getUserInfo(token),
      findLinkedAccount,
    }),
  };
}

export function hardenGithubProviderOptions({
  options,
  findLinkedAccount,
}: {
  options: Omit<GithubOptions, 'getUserInfo'>;
  findLinkedAccount: FindLinkedAccount;
}): GithubOptions {
  const stock = github(options);
  return {
    ...options,
    getUserInfo: withProvenEmail({
      providerId: 'github',
      stockGetUserInfo: (token) => stock.getUserInfo(token),
      findLinkedAccount,
    }),
  };
}

/**
 * `mapProfileToUser` stays on the stock instance: it is where the Microsoft
 * `emailVerified` value comes from (see ./microsoft-email.ts). The `oid` alias
 * adoption runs after the email proof, inside the stock `getUserInfo` call the
 * 1.7 callback makes before it resolves the account (see
 * ./microsoft-account-id.ts).
 */
export function hardenMicrosoftProviderOptions({
  options,
  findLinkedAccount,
  adoptAccountId = adoptMicrosoftAccountIdInDatabase,
}: {
  options: Omit<MicrosoftOptions, 'getUserInfo'>;
  findLinkedAccount: FindLinkedAccount;
  adoptAccountId?: AdoptMicrosoftAccountId;
}): MicrosoftOptions {
  const stock = microsoft(options);
  return {
    ...options,
    getUserInfo: withMicrosoftAccountAdoption({
      getUserInfo: withProvenEmail({
        providerId: 'microsoft',
        stockGetUserInfo: (token) => stock.getUserInfo(token),
        findLinkedAccount,
      }),
      adoptAccountId,
    }),
  };
}
