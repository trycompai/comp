import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Req,
  Res,
  HttpException,
  HttpStatus,
  Logger,
  UseGuards,
} from '@nestjs/common';
import { ApiTags, ApiSecurity, ApiOperation } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { randomBytes, createHash } from 'crypto';
import { db } from '@db';
import { auth } from '../../auth/auth.server';
import { HybridAuthGuard } from '../../auth/hybrid-auth.guard';
import { PermissionGuard } from '../../auth/permission.guard';
import { SessionOnlyGuard } from '../../auth/session-only.guard';
import { RequirePermission } from '../../auth/require-permission.decorator';
import { OrganizationId, UserId } from '../../auth/auth-context.decorator';
import { OAuthStateRepository } from '../repositories/oauth-state.repository';
import { ProviderRepository } from '../repositories/provider.repository';
import { ConnectionRepository } from '../repositories/connection.repository';
import { CredentialVaultService } from '../services/credential-vault.service';
import { ConnectionService } from '../services/connection.service';
import { OAuthCredentialsService } from '../services/oauth-credentials.service';
import { AutoCheckRunnerService } from '../services/auto-check-runner.service';
import { getManifest, type OAuthConfig } from '@trycompai/integration-platform';
import { getSafeOAuthReturnUrl } from './oauth-return-url';

interface StartOAuthDto {
  providerSlug: string;
  redirectUrl?: string;
}

interface OAuthCallbackQuery {
  code: string;
  state: string;
  error?: string;
  error_description?: string;
  // Present when GitHub returns from an App installation (install-time OAuth).
  // Used only as a loop guard for the install redirect — never persisted.
  installation_id?: string;
}

@Controller({ path: 'integrations/oauth', version: '1' })
@ApiTags('Integrations')
@ApiSecurity('apikey')
export class OAuthController {
  private readonly logger = new Logger(OAuthController.name);

  constructor(
    private readonly oauthStateRepository: OAuthStateRepository,
    private readonly providerRepository: ProviderRepository,
    private readonly connectionRepository: ConnectionRepository,
    private readonly credentialVaultService: CredentialVaultService,
    private readonly connectionService: ConnectionService,
    private readonly oauthCredentialsService: OAuthCredentialsService,
    private readonly autoCheckRunnerService: AutoCheckRunnerService,
  ) {}

  /**
   * Check if OAuth credentials are available for a provider
   */
  @Get('availability')
  @ApiOperation({ summary: 'Check OAuth provider availability' })
  @UseGuards(HybridAuthGuard, PermissionGuard)
  @RequirePermission('integration', 'read')
  async checkAvailability(
    @Query('providerSlug') providerSlug: string,
    @OrganizationId() organizationId: string,
  ) {
    if (!providerSlug) {
      throw new HttpException(
        'providerSlug is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    return this.oauthCredentialsService.checkAvailability(
      providerSlug,
      organizationId,
    );
  }

  /**
   * Start OAuth flow - returns authorization URL
   */
  @Post('start')
  @ApiOperation({ summary: 'Start an OAuth authorization flow' })
  // SessionOnlyGuard rejects API-key and service-token callers with a 403
  // before @UserId() is evaluated. The OAuth callback also requires a real
  // session (see checkSessionMatchesState), so non-session auth could never
  // complete the flow anyway.
  @UseGuards(HybridAuthGuard, SessionOnlyGuard, PermissionGuard)
  @RequirePermission('integration', 'create')
  async startOAuth(
    @OrganizationId() organizationId: string,
    @UserId() userId: string,
    @Body() body: StartOAuthDto,
  ): Promise<{ authorizationUrl: string }> {
    const { providerSlug, redirectUrl } = body;

    // Get manifest and OAuth config
    const manifest = getManifest(providerSlug);
    if (!manifest) {
      throw new HttpException(
        `Provider ${providerSlug} not found`,
        HttpStatus.NOT_FOUND,
      );
    }

    if (manifest.auth.type !== 'oauth2') {
      throw new HttpException(
        `Provider ${providerSlug} does not use OAuth`,
        HttpStatus.BAD_REQUEST,
      );
    }

    const oauthConfig = manifest.auth.config;

    // Get OAuth credentials (org-level or platform-level)
    const credentials = await this.oauthCredentialsService.getCredentials(
      providerSlug,
      organizationId,
    );

    if (!credentials) {
      const availability = await this.oauthCredentialsService.checkAvailability(
        providerSlug,
        organizationId,
      );
      throw new HttpException(
        {
          message: `No OAuth credentials available for ${providerSlug}`,
          setupInstructions: availability.setupInstructions,
          createAppUrl: availability.createAppUrl,
        },
        HttpStatus.PRECONDITION_FAILED,
      );
    }

    // Ensure provider exists in DB
    await this.providerRepository.upsert({
      slug: manifest.id,
      name: manifest.name,
      category: manifest.category,
      capabilities: manifest.capabilities,
      isActive: manifest.isActive,
    });

    // Generate PKCE code verifier if needed
    let codeVerifier: string | undefined;
    let codeChallenge: string | undefined;

    if (oauthConfig.pkce) {
      codeVerifier = randomBytes(32).toString('base64url');
      codeChallenge = createHash('sha256')
        .update(codeVerifier)
        .digest('base64url');
    }

    // Create OAuth state record
    const oauthState = await this.oauthStateRepository.create({
      providerSlug,
      organizationId,
      userId,
      codeVerifier,
      redirectUrl,
    });

    // Build authorization URL, replacing any placeholders with additional OAuth settings
    let authorizeUrl = oauthConfig.authorizeUrl;
    if (credentials.customSettings && oauthConfig.additionalOAuthSettings) {
      // Dynamically replace tokens based on additionalOAuthSettings definition
      for (const setting of oauthConfig.additionalOAuthSettings) {
        if (setting.token && credentials.customSettings[setting.id]) {
          authorizeUrl = authorizeUrl.replace(
            setting.token,
            String(credentials.customSettings[setting.id]),
          );
        }
      }
    }
    const authUrl = new URL(authorizeUrl);

    // Standard OAuth2 params
    authUrl.searchParams.set('client_id', credentials.clientId);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('state', oauthState.state);

    // Callback URL
    const callbackUrl = `${process.env.BASE_URL || 'http://localhost:3333'}/v1/integrations/oauth/callback`;
    authUrl.searchParams.set('redirect_uri', callbackUrl);

    // Scopes
    if (credentials.scopes.length > 0) {
      authUrl.searchParams.set('scope', credentials.scopes.join(' '));
    }

    // PKCE
    if (codeChallenge) {
      authUrl.searchParams.set('code_challenge', codeChallenge);
      authUrl.searchParams.set('code_challenge_method', 'S256');
    }

    // Additional authorization params from manifest
    if (oauthConfig.authorizationParams) {
      for (const [key, value] of Object.entries(
        oauthConfig.authorizationParams,
      )) {
        authUrl.searchParams.set(key, String(value));
      }
    }

    this.logger.log(
      `Starting OAuth flow for ${providerSlug}, org: ${organizationId} (credentials from ${credentials.source})`,
    );

    return { authorizationUrl: authUrl.toString() };
  }

  /**
   * OAuth callback - exchanges code for tokens.
   *
   * Note: this endpoint is intentionally not protected by HybridAuthGuard so
   * that external OAuth providers can redirect the user's browser back to it.
   * Defense-in-depth session validation is performed manually below: after the
   * server-side `state` token is validated, we additionally require that the
   * caller's session matches the user/org that initiated the flow. If the
   * session is missing or mismatched, the flow is rejected — the user must
   * restart it from the originating browser/session.
   */
  @Get('callback')
  @ApiOperation({ summary: 'Handle OAuth provider callback' })
  async oauthCallback(
    @Query() query: OAuthCallbackQuery,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { code, state, error, error_description } = query;

    // Handle OAuth errors
    if (error) {
      this.logger.error(`OAuth error: ${error} - ${error_description}`);
      const errorUrl = this.buildRedirectUrl(null, {
        error,
        error_description: error_description || 'OAuth authorization failed',
      });
      res.redirect(errorUrl);
      return;
    }

    if (!code || !state) {
      const errorUrl = this.buildRedirectUrl(null, {
        error: 'invalid_request',
        error_description: 'Missing code or state parameter',
      });
      res.redirect(errorUrl);
      return;
    }

    // Validate state
    const oauthState = await this.oauthStateRepository.findByState(state);
    if (!oauthState) {
      const errorUrl = this.buildRedirectUrl(null, {
        error: 'invalid_state',
        error_description: 'Invalid or expired OAuth state',
      });
      res.redirect(errorUrl);
      return;
    }

    if (oauthState.expiresAt < new Date()) {
      await this.oauthStateRepository.delete(state);
      const errorUrl = this.buildRedirectUrl(
        oauthState.redirectUrl,
        {
          error: 'expired_state',
          error_description: 'OAuth state has expired',
        },
        oauthState.organizationId,
      );
      res.redirect(errorUrl);
      return;
    }

    // Defense-in-depth: ensure the same browser session that started the flow
    // is the one completing it. The `state` token alone provides CSRF
    // protection, but a session match guards against state-token leakage and
    // ensures the completing user still has an active session for the org.
    const sessionMismatch = await this.checkSessionMatchesState(
      req,
      oauthState,
    );
    if (sessionMismatch) {
      await this.oauthStateRepository.delete(state);
      this.logger.warn(
        `OAuth callback session mismatch (${sessionMismatch.reason}) for state belonging to user ${oauthState.userId}, org ${oauthState.organizationId}`,
      );
      const errorUrl = this.buildRedirectUrl(
        oauthState.redirectUrl,
        {
          error: 'session_mismatch',
          error_description: sessionMismatch.message,
        },
        oauthState.organizationId,
      );
      res.redirect(errorUrl);
      return;
    }

    try {
      // Get manifest and OAuth config
      const manifest = getManifest(oauthState.providerSlug);
      if (!manifest || manifest.auth.type !== 'oauth2') {
        throw new Error(`Invalid provider: ${oauthState.providerSlug}`);
      }

      const oauthConfig = manifest.auth.config;

      // Get OAuth credentials
      const credentials = await this.oauthCredentialsService.getCredentials(
        oauthState.providerSlug,
        oauthState.organizationId,
      );

      if (!credentials) {
        throw new Error('OAuth credentials no longer available');
      }

      // Exchange code for tokens
      const tokens = await this.exchangeCodeForTokens(
        oauthConfig,
        credentials,
        code,
        oauthState.codeVerifier,
      );

      // GitHub App: user *authorization* and app *installation* are separate on
      // GitHub. A user can complete OAuth without installing the App, producing a
      // token that can read no repositories. If GitHub definitively reports no
      // installation, don't finalize a useless connection — send the user to
      // install the App (choose org + repositories). They return through
      // install-time OAuth (with an installation_id) and this check then passes.
      // Fails open on any uncertainty so a valid connection is never blocked by a
      // transient error.
      if (
        oauthState.providerSlug === 'github-app' &&
        (await this.githubAppInstallationMissing(tokens.access_token))
      ) {
        // First pass (came from plain authorize, no installation_id): send the
        // user to install the App, then they return here via install-time OAuth.
        if (!query.installation_id && oauthConfig.installUrl) {
          // Create the install-handoff state BEFORE deleting the original one.
          // If creation fails, the original state survives so the outer catch can
          // clean it up and still emit an error redirect — deleting first would
          // make the catch's delete throw (record gone) and hang the request.
          const installState = await this.oauthStateRepository.create({
            providerSlug: oauthState.providerSlug,
            organizationId: oauthState.organizationId,
            userId: oauthState.userId,
            redirectUrl: oauthState.redirectUrl ?? undefined,
          });
          await this.oauthStateRepository.delete(state);
          const installRedirect = new URL(oauthConfig.installUrl);
          installRedirect.searchParams.set('state', installState.state);
          this.logger.log(
            `GitHub App authorized but not installed; redirecting org ${oauthState.organizationId} to install`,
          );
          res.redirect(installRedirect.toString());
          return;
        }

        // We already came back from an install attempt but still see no
        // installation — stop rather than loop.
        await this.oauthStateRepository.delete(state);
        this.logger.warn(
          `GitHub App still not installed after install attempt for org ${oauthState.organizationId}`,
        );
        const errorUrl = this.buildRedirectUrl(
          oauthState.redirectUrl,
          {
            error: 'github_app_not_installed',
            error_description:
              'The GitHub App was not installed on your organization. Please install it (selecting at least one repository) and try again.',
          },
          oauthState.organizationId,
        );
        res.redirect(errorUrl);
        return;
      }

      // Get or create provider
      const provider = await this.providerRepository.findBySlug(
        oauthState.providerSlug,
      );
      if (!provider) {
        throw new Error(`Provider not found: ${oauthState.providerSlug}`);
      }

      // Get or create connection
      let connection = await this.connectionRepository.findByProviderAndOrg(
        provider.id,
        oauthState.organizationId,
      );

      if (!connection) {
        connection = await this.connectionService.createConnection({
          providerSlug: oauthState.providerSlug,
          organizationId: oauthState.organizationId,
          authStrategy: 'oauth2',
        });
      }

      // Store tokens and mark connection as active
      await this.credentialVaultService.storeOAuthTokens(
        connection.id,
        tokens,
        {
          preserveExistingRefreshToken:
            oauthState.providerSlug === 'gcp' ||
            oauthState.providerSlug === 'google-workspace',
        },
      );

      // Mark cloud OAuth reconnect completion so reconnect banners clear after successful OAuth.
      if (manifest.category === 'Cloud') {
        const metadata =
          connection.metadata &&
          typeof connection.metadata === 'object' &&
          !Array.isArray(connection.metadata)
            ? (connection.metadata as Record<string, unknown>)
            : {};
        connection = await this.connectionRepository.update(connection.id, {
          metadata: {
            ...metadata,
            reconnectedAt: new Date().toISOString(),
          },
        });
      }

      // NOTE: GitHub's App install flow returns an `installation_id` on this
      // callback, but that value is attacker-spoofable — GitHub's own docs say
      // not to rely on it — so we intentionally do NOT persist it here, and
      // nothing reads it today. If/when GitHub App installation-token auth is
      // added, resolve the installation via `GET /user/installations` with the
      // user token (which also proves the user owns it) rather than trusting the
      // value from this callback.

      await this.connectionService.activateConnection(connection.id);

      // Provider-specific post-OAuth actions
      if (oauthState.providerSlug === 'rippling') {
        // Rippling requires calling mark_app_installed to finalize
        // See: https://developer.rippling.com/documentation/developer-portal/v2-guides/installation
        await this.markRipplingAppInstalled(tokens.access_token);
      }

      // Clean up state
      await this.oauthStateRepository.delete(state);

      this.logger.log(
        `OAuth completed for ${oauthState.providerSlug}, org: ${oauthState.organizationId}`,
      );

      // Auto-run checks if possible (fire and forget - don't block the redirect)
      this.autoCheckRunnerService
        .tryAutoRunChecks(connection.id)
        .then((didRun) => {
          if (didRun) {
            this.logger.log(
              `Auto-ran checks for ${oauthState.providerSlug} after OAuth`,
            );
          }
        })
        .catch((err) => {
          this.logger.warn(
            `Failed to auto-run checks after OAuth: ${err.message}`,
          );
        });

      // GCP: skip automatic service detection and scan after OAuth.
      // The user must first select projects on the integrations page.
      // Service detection and scanning run after project selection.

      // Redirect to success URL
      const successUrl = this.buildRedirectUrl(
        oauthState.redirectUrl,
        {
          success: 'true',
          provider: oauthState.providerSlug,
        },
        oauthState.organizationId,
      );
      res.redirect(successUrl);
    } catch (err) {
      this.logger.error(`OAuth callback error: ${err}`);
      await this.oauthStateRepository.delete(state);

      const errorUrl = this.buildRedirectUrl(
        oauthState.redirectUrl,
        {
          error: 'token_exchange_failed',
          error_description:
            err instanceof Error
              ? err.message
              : 'Failed to exchange code for tokens',
        },
        oauthState.organizationId,
      );
      res.redirect(errorUrl);
    }
  }

  /**
   * Verify that the caller's better-auth session matches the user (and active
   * org, when present) recorded on the OAuthState. Returns a reason on
   * mismatch, or `null` if the session is OK to continue. We intentionally
   * resolve the session manually (rather than via HybridAuthGuard) so we can
   * return a friendly redirect with `error=session_mismatch` instead of a 401.
   */
  private async checkSessionMatchesState(
    req: Request,
    oauthState: { userId: string; organizationId: string },
  ): Promise<{ reason: string; message: string } | null> {
    const headers = new Headers();
    const authHeader = req.headers['authorization'];
    if (typeof authHeader === 'string' && authHeader) {
      headers.set('authorization', authHeader);
    }
    const cookieHeader = req.headers['cookie'];
    if (typeof cookieHeader === 'string' && cookieHeader) {
      headers.set('cookie', cookieHeader);
    }

    if (!authHeader && !cookieHeader) {
      return {
        reason: 'no_session',
        message:
          'No active session. Please sign in and restart the integration flow.',
      };
    }

    const session = await auth.api.getSession({ headers });
    const sessionUserId = session?.user?.id;
    if (!sessionUserId) {
      return {
        reason: 'no_session',
        message:
          'No active session. Please sign in and restart the integration flow.',
      };
    }

    if (sessionUserId !== oauthState.userId) {
      return {
        reason: 'user_mismatch',
        message:
          'OAuth flow can only be completed by the user who initiated it.',
      };
    }

    // The state binds the organization the flow was started for (the page
    // organization, which can differ from the session's active one when
    // another tab switched it). Require that the user is still an active
    // member there.
    const member = await db.member.findFirst({
      where: {
        userId: sessionUserId,
        organizationId: oauthState.organizationId,
        isActive: true,
        deactivated: false,
      },
      select: { id: true },
    });
    if (!member) {
      return {
        reason: 'organization_mismatch',
        message:
          'You are no longer an active member of the organization this OAuth flow was started for.',
      };
    }

    return null;
  }

  private async exchangeCodeForTokens(
    config: OAuthConfig,
    credentials: { clientId: string; clientSecret: string },
    code: string,
    codeVerifier?: string | null,
  ): Promise<{
    access_token: string;
    refresh_token?: string;
    token_type?: string;
    expires_in?: number;
    scope?: string;
    // Multi-DC providers (e.g. Zoho) return the data-center-specific API host
    // here; it is persisted so the check runtime targets the correct region.
    api_domain?: string;
  }> {
    const callbackUrl = `${process.env.BASE_URL || 'http://localhost:3333'}/v1/integrations/oauth/callback`;

    // Build token request body
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: callbackUrl,
    });

    // Add PKCE verifier if present
    if (codeVerifier) {
      body.set('code_verifier', codeVerifier);
    }

    // Add additional token params from manifest
    if (config.tokenParams) {
      for (const [key, value] of Object.entries(config.tokenParams)) {
        body.set(key, String(value));
      }
    }

    // Prepare headers
    const headers: Record<string, string> = {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };

    // Add client credentials based on auth method
    // Per OAuth 2.0 RFC 6749 Section 2.3.1, when using HTTP Basic auth (header),
    // client credentials should NOT be included in the request body
    if (config.clientAuthMethod === 'header') {
      const creds = Buffer.from(
        `${credentials.clientId}:${credentials.clientSecret}`,
      ).toString('base64');
      headers['Authorization'] = `Basic ${creds}`;
    } else {
      // Default: send in body
      body.set('client_id', credentials.clientId);
      body.set('client_secret', credentials.clientSecret);
    }

    // Make token request
    const response = await fetch(config.tokenUrl, {
      method: 'POST',
      headers,
      body: body.toString(),
    });

    if (!response.ok) {
      const errorBody = await response.text();
      this.logger.error(
        `Token exchange failed: ${response.status} - ${errorBody}`,
      );
      throw new Error(`Token exchange failed: ${response.status}`);
    }

    const tokens = await response.json();

    if (!tokens.access_token) {
      throw new Error('No access token in response');
    }

    return tokens;
  }

  /**
   * Returns true ONLY when GitHub definitively reports that the user has no
   * installation of the GitHub App. A GitHub App user token can be obtained
   * without the App being installed (install and user-authorization are separate
   * steps), and such a token cannot read any repositories. Fails open — on any
   * non-OK response or error we return false so a valid connection is never
   * blocked by a transient failure.
   */
  private async githubAppInstallationMissing(
    accessToken: string,
  ): Promise<boolean> {
    try {
      const response = await fetch(
        'https://api.github.com/user/installations',
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/vnd.github+json',
            'User-Agent': 'CompAI-Integration',
          },
        },
      );
      if (!response.ok) return false;
      const data = (await response.json()) as { total_count?: number };
      return data?.total_count === 0;
    } catch (error) {
      this.logger.warn(`Failed to verify GitHub App installation: ${error}`);
      return false;
    }
  }

  /**
   * Mark Rippling app as installed (required by Rippling)
   * See: https://developer.rippling.com/documentation/developer-portal/v2-guides/installation
   */
  private async markRipplingAppInstalled(accessToken: string): Promise<void> {
    try {
      const response = await fetch(
        'https://api.rippling.com/platform/api/mark_app_installed',
        {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
        },
      );

      if (!response.ok) {
        const errorText = await response.text();
        this.logger.warn(
          `Failed to mark Rippling app as installed: ${response.status} - ${errorText}`,
        );
        // Don't throw - the OAuth flow itself succeeded
      } else {
        await response.json(); // consume body
        this.logger.log('Rippling app marked as installed');
      }
    } catch (error) {
      this.logger.warn(`Error marking Rippling app as installed: ${error}`);
      // Don't throw - the OAuth flow itself succeeded
    }
  }

  private buildRedirectUrl(
    baseUrl: string | null | undefined,
    params: Record<string, string>,
    organizationId?: string,
  ): string {
    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    // The stored return URL comes from the caller; follow it only on the app origin.
    const safeBaseUrl = baseUrl
      ? getSafeOAuthReturnUrl({ candidate: baseUrl, appUrl })
      : null;
    let targetUrl: string;
    if (safeBaseUrl) {
      targetUrl = safeBaseUrl;
    } else {
      targetUrl = appUrl;
      if (organizationId) {
        targetUrl += `/${organizationId}/integrations`;
      } else {
        targetUrl += '/integrations';
      }
    }

    const url = new URL(targetUrl);
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    return url.toString();
  }
}
