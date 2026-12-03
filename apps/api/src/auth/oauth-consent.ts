import { NotFoundException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, Matches } from 'class-validator';
import { db } from '@db';
import { verifyOAuthQueryParams } from '@better-auth/oauth-provider';
import { parsePendingAuthorization } from './oauth-pending-authorization';

export class OAuthConsentQueryDto {
  @ApiPropertyOptional({
    description:
      'The signed authorization query the consent page received, without the leading "?"',
  })
  @IsOptional()
  @IsString()
  oauth_query?: string;

  @ApiPropertyOptional({
    description: '1.6 consent code (no longer issued by the provider)',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{16,128}$/)
  consent_code?: string;
}

export interface PendingConsent {
  clientName: string;
  redirectUri: string;
  scopes: string[];
}

/**
 * The authorization waiting for this user's approval, for the app's consent
 * screen.
 *
 * `oauth_query` is the signed query string the provider appended to the
 * consentPage redirect. Its signature is verified with the auth secret using
 * the provider's own helper (1.7.7 exports `verifyOAuthQueryParams`, which
 * recomputes the HMAC over the canonicalized signed parameters and checks
 * `exp`), so a tampered or expired query is refused. A valid signature does not
 * replace the client check: the client must exist and be enabled here.
 */
export async function getPendingConsent({
  oauthQuery,
  consentCode,
  userId,
  secret = process.env.SECRET_KEY ?? '',
}: {
  oauthQuery?: string;
  consentCode?: string;
  userId: string;
  secret?: string;
}): Promise<PendingConsent> {
  if (oauthQuery) {
    return getSignedQueryConsent({ oauthQuery, secret });
  }
  if (consentCode) {
    return getLegacyConsent({ consentCode, userId });
  }
  throw new NotFoundException();
}

async function getSignedQueryConsent({
  oauthQuery,
  secret,
}: {
  oauthQuery: string;
  secret: string;
}): Promise<PendingConsent> {
  if (secret.length === 0) throw new NotFoundException();
  if (!(await verifyOAuthQueryParams(oauthQuery, secret))) {
    throw new NotFoundException();
  }

  const params = new URLSearchParams(oauthQuery);
  const clientId = params.get('client_id');
  const redirectUri = params.get('redirect_uri');
  if (!clientId || !redirectUri) throw new NotFoundException();

  const client = await db.oauthClient.findUnique({
    where: { clientId },
    select: { name: true, disabled: true, scopes: true },
  });
  if (!client || client.disabled) throw new NotFoundException();

  const requestedScopes = (params.get('scope') ?? '')
    .split(' ')
    .filter((scope) => scope.length > 0);

  return {
    clientName: client.name ?? clientId,
    redirectUri,
    scopes: requestedScopes.length > 0 ? requestedScopes : client.scopes,
  };
}

/**
 * The 1.6 flow: a consent code stored in the verification table. No 1.7
 * authorization creates one, so this answers 404 for every new request; it
 * stays so a page still open from before the deploy fails with 404 rather than
 * a validation error.
 */
async function getLegacyConsent({
  consentCode,
  userId,
}: {
  consentCode: string;
  userId: string;
}): Promise<PendingConsent> {
  const record = await db.verification.findFirst({
    where: { identifier: consentCode },
    orderBy: { createdAt: 'desc' },
    select: { value: true, expiresAt: true },
  });
  const pending =
    record && record.expiresAt > new Date()
      ? parsePendingAuthorization(record.value)
      : null;
  if (!pending?.requireConsent || pending.userId !== userId) {
    throw new NotFoundException();
  }

  const client = await db.oauthApplication.findUnique({
    where: { clientId: pending.clientId },
    select: { name: true, disabled: true },
  });
  if (!client || client.disabled) throw new NotFoundException();

  return {
    clientName: client.name,
    redirectUri: pending.redirectURI,
    scopes: [],
  };
}
