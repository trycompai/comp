import {
  Controller,
  Post,
  Get,
  Param,
  Query,
  Body,
  HttpException,
  HttpStatus,
  Logger,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiPropertyOptional,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { HybridAuthGuard } from '../../auth/hybrid-auth.guard';
import { PermissionGuard } from '../../auth/permission.guard';
import { RequirePermission } from '../../auth/require-permission.decorator';
import { OrganizationId, AuthContext } from '../../auth/auth-context.decorator';
import type { AuthContext as AuthContextType } from '../../auth/types';
import { db } from '@db';
import type { Prisma } from '@db';
import { ConnectionRepository } from '../repositories/connection.repository';
import { CredentialVaultService } from '../services/credential-vault.service';
import { OAuthCredentialsService } from '../services/oauth-credentials.service';
import {
  getManifest,
  registry,
  matchesSyncFilterTerms,
  parseSyncFilterTerms,
  interpretDeclarativeSync,
  interpretDeclarativeDeviceSync,
  type OAuthConfig,
  type SyncDefinition,
} from '@trycompai/integration-platform';
import { IntegrationSyncLoggerService } from '../services/integration-sync-logger.service';
import { GenericEmployeeSyncService } from '../services/generic-employee-sync.service';
import { resolveSyncEmployeeFilter } from '../services/sync-employee-filter';
import { GenericDeviceSyncService } from '../services/generic-device-sync.service';
import { DynamicIntegrationRepository } from '../repositories/dynamic-integration.repository';
import { CheckRunRepository } from '../repositories/check-run.repository';
import { createCheckContext } from '@trycompai/integration-platform';
import { filterUsersByOrgUnits } from './sync-ou-filter';
import { isProtectedFromSyncDeactivation } from './sync-member-guards';
import { deactivateAndCancelInvitations } from '../../people/utils/cancel-removed-member-invitations';
import {
  MemberValidator,
  OTHER_ORGANIZATION_SKIP_REASON,
} from '../../people/utils/member-validator';

interface GoogleWorkspaceUser {
  id: string;
  primaryEmail: string;
  name: {
    fullName: string;
    givenName?: string;
    familyName?: string;
  };
  isAdmin?: boolean;
  suspended?: boolean;
  orgUnitPath?: string;
  creationTime?: string;
}

interface GoogleWorkspaceUsersResponse {
  users?: GoogleWorkspaceUser[];
  nextPageToken?: string;
}

type GoogleWorkspaceSyncFilterMode = 'all' | 'exclude' | 'include';

const GOOGLE_WORKSPACE_SYNC_FILTER_MODES =
  new Set<GoogleWorkspaceSyncFilterMode>(['all', 'exclude', 'include']);

// Body for POST /v1/integrations/sync/employee-sync-provider. Pass a provider
// slug to set it as the org's employee-sync provider, or null/omit to clear it.
// Class (not inline type) so swagger + the ValidationPipe whitelist accept it.
class SetEmployeeSyncProviderDto {
  // UI sends organizationId in the body; ignored by the handler (derived from auth).
  @ApiPropertyOptional({
    description:
      'Auto-resolved from your API key / session. You can omit this; it is ignored by the server.',
  })
  @IsOptional()
  @IsString()
  organizationId?: string;

  @ApiPropertyOptional({
    description:
      'Provider slug to use for employee sync (must have the "sync" capability in its manifest — call list-providers to see options). Pass null or omit the field to disable employee sync for this org.',
    example: 'google-workspace',
    nullable: true,
  })
  @IsOptional()
  @IsString()
  provider?: string | null;
}

@Controller({ path: 'integrations/sync', version: '1' })
@ApiTags('Integrations')
@UseGuards(HybridAuthGuard, PermissionGuard)
@ApiSecurity('apikey')
export class SyncController {
  private readonly logger = new Logger(SyncController.name);

  constructor(
    private readonly connectionRepository: ConnectionRepository,
    private readonly credentialVaultService: CredentialVaultService,
    private readonly oauthCredentialsService: OAuthCredentialsService,
    private readonly syncLoggerService: IntegrationSyncLoggerService,
    private readonly genericSyncService: GenericEmployeeSyncService,
    private readonly genericDeviceSyncService: GenericDeviceSyncService,
    private readonly dynamicIntegrationRepo: DynamicIntegrationRepository,
    private readonly checkRunRepo: CheckRunRepository,
  ) {}

  /**
   * Sync employees from Google Workspace
   */
  @Post('google-workspace/employees')
  @ApiOperation({ summary: 'Sync Google Workspace employees' })
  @RequirePermission('integration', 'update')
  async syncGoogleWorkspaceEmployees(
    @OrganizationId() organizationId: string,
    @Query('connectionId') connectionId: string,
  ) {
    if (!connectionId) {
      throw new HttpException(
        'connectionId is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Get the connection
    const connection = await this.connectionRepository.findById(connectionId);
    if (!connection) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    if (connection.organizationId !== organizationId) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    // Get the provider to check the slug
    const provider = await db.integrationProvider.findUnique({
      where: { id: connection.providerId },
    });

    if (!provider || provider.slug !== 'google-workspace') {
      throw new HttpException(
        'This endpoint only supports Google Workspace connections',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Get the manifest
    const manifest = getManifest('google-workspace');
    if (!manifest) {
      throw new HttpException(
        'Google Workspace manifest not found',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    // Get credentials
    let credentials =
      await this.credentialVaultService.getDecryptedCredentials(connectionId);
    if (!credentials?.access_token) {
      throw new HttpException(
        'No valid credentials found. Please reconnect the integration.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Try to refresh the token if it might be expired (Google tokens expire after 1 hour)
    if (manifest.auth.type === 'oauth2' && credentials.refresh_token) {
      const oauthConfig = manifest.auth.config;
      try {
        // Get OAuth credentials (client ID/secret) for the refresh
        const oauthCredentials =
          await this.oauthCredentialsService.getCredentials(
            'google-workspace',
            organizationId,
          );

        if (oauthCredentials) {
          const newToken = await this.credentialVaultService.refreshOAuthTokens(
            connectionId,
            {
              tokenUrl: oauthConfig.tokenUrl,
              refreshUrl: oauthConfig.refreshUrl,
              clientId: oauthCredentials.clientId,
              clientSecret: oauthCredentials.clientSecret,
              clientAuthMethod: oauthConfig.clientAuthMethod,
              scope: oauthCredentials.scopes.join(' '),
              tokenParams: oauthConfig.tokenParams,
            },
          );
          if (newToken) {
            // Re-fetch credentials to get the new token
            credentials =
              await this.credentialVaultService.getDecryptedCredentials(
                connectionId,
              );
            if (!credentials?.access_token) {
              throw new Error('Failed to get refreshed credentials');
            }
            this.logger.log(
              'Successfully refreshed Google Workspace OAuth token',
            );
          }
        }
      } catch (refreshError) {
        this.logger.warn(
          `Token refresh failed, trying with existing token: ${refreshError}`,
        );
      }
    }

    // Final check that we have valid credentials
    const accessToken = credentials?.access_token;
    if (!accessToken) {
      throw new HttpException(
        'No valid credentials found. Please reconnect the integration.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Fetch users from Google Workspace
    const users: GoogleWorkspaceUser[] = [];
    let nextPageToken: string | undefined;

    try {
      do {
        const url = new URL(
          'https://admin.googleapis.com/admin/directory/v1/users',
        );
        url.searchParams.set('customer', 'my_customer');
        url.searchParams.set('maxResults', '500');
        url.searchParams.set('orderBy', 'email');
        if (nextPageToken) {
          url.searchParams.set('pageToken', nextPageToken);
        }

        const response = await fetch(url.toString(), {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
        });

        if (!response.ok) {
          if (response.status === 401) {
            throw new HttpException(
              'Google Workspace credentials expired. Please reconnect.',
              HttpStatus.UNAUTHORIZED,
            );
          }
          const errorText = await response.text();
          this.logger.error(
            `Google API error: ${response.status} ${response.statusText} - ${errorText}`,
          );
          throw new HttpException(
            'Failed to fetch users from Google Workspace',
            HttpStatus.BAD_GATEWAY,
          );
        }

        const data: GoogleWorkspaceUsersResponse = await response.json();
        if (data.users) {
          users.push(...data.users);
        }
        nextPageToken = data.nextPageToken;
      } while (nextPageToken);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(`Error fetching Google Workspace users: ${error}`);
      throw new HttpException(
        'Failed to fetch users from Google Workspace',
        HttpStatus.BAD_GATEWAY,
      );
    }

    const syncVariables = (connection.variables || {}) as Record<
      string,
      unknown
    >;

    // Filter by organizational unit if configured
    const targetOrgUnits = Array.isArray(syncVariables.target_org_units)
      ? (syncVariables.target_org_units as string[])
      : undefined;
    const ouFilteredUsers = filterUsersByOrgUnits(users, targetOrgUnits);

    if (targetOrgUnits && targetOrgUnits.length > 0) {
      this.logger.log(
        `Google Workspace OU filter kept ${ouFilteredUsers.length}/${users.length} users (OUs: ${targetOrgUnits.join(', ')})`,
      );
    }

    const rawSyncFilterMode = syncVariables.sync_user_filter_mode;
    const syncFilterMode: GoogleWorkspaceSyncFilterMode =
      typeof rawSyncFilterMode === 'string' &&
      GOOGLE_WORKSPACE_SYNC_FILTER_MODES.has(
        rawSyncFilterMode as GoogleWorkspaceSyncFilterMode,
      )
        ? (rawSyncFilterMode as GoogleWorkspaceSyncFilterMode)
        : 'all';
    const excludedTerms = parseSyncFilterTerms(
      syncVariables.sync_excluded_emails,
    );
    const includedTerms = parseSyncFilterTerms(
      syncVariables.sync_included_emails,
    );

    let effectiveSyncFilterMode = syncFilterMode;
    if (syncFilterMode === 'include' && includedTerms.length === 0) {
      this.logger.warn(
        `Google Workspace sync for org ${organizationId} is set to include mode, but include list is empty. Falling back to all users.`,
      );
      effectiveSyncFilterMode = 'all';
    }

    const filteredUsers = ouFilteredUsers.filter((user) => {
      const email = user.primaryEmail.toLowerCase();

      if (effectiveSyncFilterMode === 'exclude' && excludedTerms.length > 0) {
        return !matchesSyncFilterTerms(email, excludedTerms);
      }

      if (effectiveSyncFilterMode === 'include') {
        return matchesSyncFilterTerms(email, includedTerms);
      }

      return true;
    });

    this.logger.log(
      `Google Workspace sync filter mode "${effectiveSyncFilterMode}" kept ${filteredUsers.length}/${ouFilteredUsers.length} users`,
    );

    // Active users to import/reactivate are based on the selected filter mode
    const activeUsers = filteredUsers.filter((u) => !u.suspended);
    const filteredSuspendedEmails = new Set(
      filteredUsers
        .filter((u) => u.suspended)
        .map((u) => u.primaryEmail.toLowerCase()),
    );
    const filteredActiveEmails = new Set(
      activeUsers.map((u) => u.primaryEmail.toLowerCase()),
    );
    const allSuspendedEmails = new Set(
      ouFilteredUsers
        .filter((u) => u.suspended)
        .map((u) => u.primaryEmail.toLowerCase()),
    );
    const allActiveEmails = new Set(
      ouFilteredUsers
        .filter((u) => !u.suspended)
        .map((u) => u.primaryEmail.toLowerCase()),
    );

    this.logger.log(
      `Found ${activeUsers.length} active users and ${filteredSuspendedEmails.size} suspended users in Google Workspace after sync filtering`,
    );

    // Import users into the organization
    const results = {
      imported: 0,
      skipped: 0,
      deactivated: 0,
      reactivated: 0,
      errors: 0,
      details: [] as Array<{
        email: string;
        status:
          | 'imported'
          | 'skipped'
          | 'deactivated'
          | 'reactivated'
          | 'error';
        reason?: string;
        providerStatus?: string;
      }>,
    };

    for (const gwUser of activeUsers) {
      // Normalize email to lowercase for consistent database operations
      // This matches how we build suspendedEmails and activeEmails sets
      const normalizedEmail = gwUser.primaryEmail.toLowerCase();

      try {
        // Check if user already exists
        const existingUser = await db.user.findUnique({
          where: { email: normalizedEmail },
        });

        let userId: string;

        if (existingUser) {
          userId = existingUser.id;
        } else {
          // Create new user
          const newUser = await db.user.create({
            data: {
              email: normalizedEmail,
              name: gwUser.name.fullName || normalizedEmail.split('@')[0],
              emailVerified: true, // Google Workspace users are verified
            },
          });
          userId = newUser.id;
        }

        // Check if member already exists in this org
        const existingMember = await db.member.findFirst({
          where: {
            organizationId,
            userId,
          },
        });

        if (existingMember) {
          if (!existingMember.onboardDate && gwUser.creationTime) {
            const parsed = new Date(gwUser.creationTime);
            const onboardDate = isNaN(parsed.getTime()) ? undefined : parsed;
            if (onboardDate) {
              await db.member.update({
                where: { id: existingMember.id },
                data: { onboardDate },
              });
            }
          }
          if (existingMember.deactivated) {
            await db.member.update({
              where: { id: existingMember.id },
              data: { deactivated: false, isActive: true, offboardDate: null },
            });
            results.reactivated++;
            results.details.push({
              email: normalizedEmail,
              status: 'reactivated',
              reason: 'User is active again in Google Workspace',
            });
          } else {
            results.skipped++;
            results.details.push({
              email: normalizedEmail,
              status: 'skipped',
              reason: 'Already a member',
            });
          }
          continue;
        }

        // Create member - always as employee, admins can be promoted manually
        const gwParsed = gwUser.creationTime ? new Date(gwUser.creationTime) : null;
        const gwOnboardDate = gwParsed && !isNaN(gwParsed.getTime()) ? gwParsed : undefined;
        await db.member.create({
          data: {
            organizationId,
            userId,
            role: 'employee',
            isActive: true,
            ...(gwOnboardDate ? { onboardDate: gwOnboardDate } : {}),
          },
        });

        results.imported++;
        results.details.push({
          email: normalizedEmail,
          status: 'imported',
        });
      } catch (error) {
        this.logger.error(`Error importing Google Workspace user: ${error}`);
        results.errors++;
        results.details.push({
          email: normalizedEmail,
          status: 'error',
          reason: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    // Deactivate members who are suspended OR deleted in Google Workspace
    // Get all active members in this org
    const allOrgMembers = await db.member.findMany({
      where: {
        organizationId,
        deactivated: false,
      },
      include: {
        user: true,
      },
    });

    const deactivationGwDomains = new Set(
      ouFilteredUsers.map((u) => u.primaryEmail.split('@')[1]?.toLowerCase()),
    );
    const deactivationSuspendedEmails =
      effectiveSyncFilterMode === 'include'
        ? allSuspendedEmails
        : filteredSuspendedEmails;
    const deactivationActiveEmails =
      effectiveSyncFilterMode === 'include'
        ? allActiveEmails
        : filteredActiveEmails;

    for (const member of allOrgMembers) {
      const memberEmail = member.user.email.toLowerCase();
      const memberDomain = memberEmail.split('@')[1];
      const memberRoles = member.role
        .split(',')
        .map((role) => role.trim().toLowerCase());

      // Only check members whose email domain matches the Google Workspace domain
      if (!memberDomain || !deactivationGwDomains.has(memberDomain)) {
        continue;
      }

      // Safety guard: never auto-deactivate privileged members via sync.
      if (
        memberRoles.includes('owner') ||
        memberRoles.includes('admin') ||
        memberRoles.includes('auditor')
      ) {
        continue;
      }

      const isExcluded =
        effectiveSyncFilterMode === 'exclude' &&
        excludedTerms.length > 0 &&
        matchesSyncFilterTerms(memberEmail, excludedTerms);

      if (isExcluded) {
        try {
          await deactivateAndCancelInvitations({
            organizationId,
            userId: member.userId,
            email: member.user.email,
            deactivate: () =>
              db.member.update({
                where: { id: member.id },
                data: { deactivated: true, isActive: false },
              }),
          });
          results.deactivated++;
          results.details.push({
            email: member.user.email,
            status: 'deactivated',
            reason: 'User is excluded from Google Workspace sync',
          });
        } catch (error) {
          this.logger.error(`Error deactivating excluded member: ${error}`);
        }
        continue;
      }

      // If this member's email is suspended OR not in the active list, deactivate them
      const isSuspended = deactivationSuspendedEmails.has(memberEmail);
      const isDeleted =
        !deactivationActiveEmails.has(memberEmail) &&
        !deactivationSuspendedEmails.has(memberEmail);

      if (isSuspended || isDeleted) {
        try {
          await deactivateAndCancelInvitations({
            organizationId,
            userId: member.userId,
            email: member.user.email,
            deactivate: () =>
              db.member.update({
                where: { id: member.id },
                data: { deactivated: true, isActive: false },
              }),
          });
          results.deactivated++;
          results.details.push({
            email: member.user.email,
            status: 'deactivated',
            reason: isSuspended
              ? 'User is suspended in Google Workspace'
              : 'User was removed from Google Workspace',
          });
        } catch (error) {
          this.logger.error(`Error deactivating member: ${error}`);
        }
      }
    }

    this.logger.log(
      `Google Workspace sync complete: ${results.imported} imported, ${results.reactivated} reactivated, ${results.deactivated} deactivated, ${results.skipped} skipped, ${results.errors} errors`,
    );

    // Record that an employee sync ran. The People page reads
    // connection.lastSyncAt as "Last sync"; without this it would only ever
    // reflect the last check run, making a working daily sync look stuck.
    await this.connectionRepository.update(connectionId, {
      lastSyncAt: new Date(),
    });

    return {
      success: true,
      totalFound: activeUsers.length,
      totalSuspended: filteredSuspendedEmails.size,
      ...results,
    };
  }

  /**
   * Check if Google Workspace is connected for an organization
   */
  @Post('google-workspace/status')
  @ApiOperation({ summary: 'Get Google Workspace sync status' })
  @RequirePermission('integration', 'read')
  async getGoogleWorkspaceStatus(@OrganizationId() organizationId: string) {
    const connection = await this.connectionRepository.findBySlugAndOrg(
      'google-workspace',
      organizationId,
    );

    if (!connection || connection.status !== 'active') {
      return {
        connected: false,
        connectionId: null,
        lastSyncAt: null,
        nextSyncAt: null,
      };
    }

    return {
      connected: true,
      connectionId: connection.id,
      lastSyncAt: connection.lastSyncAt?.toISOString() ?? null,
      nextSyncAt: connection.nextSyncAt?.toISOString() ?? null,
    };
  }

  /**
   * Sync employees from Rippling
   */
  @Post('rippling/employees')
  @ApiOperation({ summary: 'Sync Rippling employees' })
  @RequirePermission('integration', 'update')
  async syncRipplingEmployees(
    @OrganizationId() organizationId: string,
    @Query('connectionId') connectionId: string,
  ) {
    if (!connectionId) {
      throw new HttpException(
        'connectionId is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Get the connection
    const connection = await this.connectionRepository.findById(connectionId);
    if (!connection) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    if (connection.organizationId !== organizationId) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    // Get the provider to check the slug
    const provider = await db.integrationProvider.findUnique({
      where: { id: connection.providerId },
    });

    if (!provider || provider.slug !== 'rippling') {
      throw new HttpException(
        'This endpoint only supports Rippling connections',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Get credentials
    let credentials =
      await this.credentialVaultService.getDecryptedCredentials(connectionId);

    if (!credentials?.access_token) {
      throw new HttpException(
        'No valid credentials found. Please reconnect the integration.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Try to refresh the token if it might be expired
    const manifest = getManifest('rippling');
    const oauthConfig =
      manifest?.auth.type === 'oauth2' ? manifest.auth.config : null;

    if (oauthConfig?.supportsRefreshToken && credentials.refresh_token) {
      try {
        const oauthCredentials =
          await this.oauthCredentialsService.getCredentials(
            'rippling',
            organizationId,
          );

        if (oauthCredentials) {
          const newToken = await this.credentialVaultService.refreshOAuthTokens(
            connectionId,
            {
              tokenUrl: oauthConfig.tokenUrl,
              refreshUrl: oauthConfig.refreshUrl,
              clientId: oauthCredentials.clientId,
              clientSecret: oauthCredentials.clientSecret,
              clientAuthMethod: oauthConfig.clientAuthMethod,
              scope: oauthCredentials.scopes.join(' '),
              tokenParams: oauthConfig.tokenParams,
            },
          );
          if (newToken) {
            credentials =
              await this.credentialVaultService.getDecryptedCredentials(
                connectionId,
              );
            if (!credentials?.access_token) {
              throw new Error('Failed to get refreshed credentials');
            }
            this.logger.log('Successfully refreshed Rippling OAuth token');
          }
        }
      } catch (refreshError) {
        this.logger.warn(
          `Token refresh failed, trying with existing token: ${refreshError}`,
        );
      }
    }

    // Verify we still have valid credentials after potential refresh
    if (!credentials?.access_token) {
      throw new HttpException(
        'No valid credentials found after refresh attempt. Please reconnect.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Fetch workers from Rippling V2 REST API
    // See: https://developer.rippling.com/documentation/developer-portal/v2-guides/user-management
    interface RipplingWorker {
      id: string;
      name?: string;
      first_name?: string;
      last_name?: string;
      work_email?: string;
      personal_email?: string;
      status?: string; // 'ACTIVE', 'TERMINATED', etc.
      employment_type?: string;
      start_date?: string;
      termination_date?: string;
      user?: {
        number?: string; // unique employee identifier
      };
    }

    interface RipplingResponse {
      results?: RipplingWorker[];
      next_link?: string;
    }

    const accessToken = credentials.access_token;

    const workers: RipplingWorker[] = [];

    try {
      // Rippling V2 REST API endpoint for listing workers
      // See: https://developer.rippling.com/documentation/developer-portal/v2-guides/user-management
      let nextUrl: string | null = 'https://rest.ripplingapis.com/workers';

      while (nextUrl) {
        this.logger.log('Fetching Rippling workers...');

        const response = await fetch(nextUrl, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: 'application/json',
          },
        });

        if (!response.ok) {
          await response.text(); // consume body
          this.logger.error(
            `Rippling API error: ${response.status} ${response.statusText}`,
          );

          if (response.status === 401) {
            throw new HttpException(
              'Rippling credentials expired. Please reconnect.',
              HttpStatus.UNAUTHORIZED,
            );
          }

          if (response.status === 403) {
            throw new HttpException(
              'Access denied. Make sure the Rippling app has the required scopes and is properly authorized.',
              HttpStatus.FORBIDDEN,
            );
          }

          throw new HttpException(
            `Rippling API error: ${response.status} ${response.statusText}`,
            HttpStatus.BAD_GATEWAY,
          );
        }

        const data: RipplingResponse = await response.json();

        // V2 API returns { results: [...], next_link: "..." }
        if (data.results && Array.isArray(data.results)) {
          workers.push(...data.results);
        } else if (Array.isArray(data)) {
          // Fallback if API returns array directly
          workers.push(...(data as unknown as RipplingWorker[]));
          break;
        }

        // Handle pagination
        nextUrl = data.next_link || null;
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(`Error fetching Rippling workers: ${error}`);
      throw new HttpException(
        `Failed to fetch workers from Rippling: ${error instanceof Error ? error.message : 'Unknown error'}`,
        HttpStatus.BAD_GATEWAY,
      );
    }

    // Helper to get email from worker (V2 uses snake_case)
    const getWorkerEmail = (w: RipplingWorker): string =>
      (w.work_email || w.personal_email || '').toLowerCase();

    // Helper to check if worker is active
    const isWorkerActive = (w: RipplingWorker): boolean => {
      const status = w.status || '';
      return status.toUpperCase() === 'ACTIVE';
    };

    // Filter to active workers only
    const activeWorkers = workers.filter(isWorkerActive);
    const inactiveEmails = new Set(
      workers
        .filter((w) => !isWorkerActive(w))
        .map(getWorkerEmail)
        .filter(Boolean),
    );
    const activeEmails = new Set(
      activeWorkers.map(getWorkerEmail).filter(Boolean),
    );

    this.logger.log(
      `Found ${activeWorkers.length} active workers and ${inactiveEmails.size} inactive/terminated workers in Rippling`,
    );

    // Derive domains from ALL Rippling workers (including inactive) to track which domains Rippling manages
    // This ensures members get deactivated even when an entire domain has no active workers
    const ripplingDomains = new Set(
      workers.map((w) => getWorkerEmail(w).split('@')[1]).filter(Boolean),
    );

    // Get all existing members
    const allOrgMembers = await db.member.findMany({
      where: {
        organizationId,
        deactivated: false,
      },
      include: { user: true },
    });

    const results = {
      imported: 0,
      reactivated: 0,
      deactivated: 0,
      skipped: 0,
      errors: 0,
      details: [] as Array<{
        email: string;
        status:
          | 'imported'
          | 'skipped'
          | 'deactivated'
          | 'reactivated'
          | 'error';
        reason?: string;
        providerStatus?: string;
      }>,
    };

    // Process active workers
    for (const worker of activeWorkers) {
      const email = getWorkerEmail(worker);
      if (!email) {
        results.skipped++;
        continue;
      }

      try {
        let userId: string;
        const existingUser = await db.user.findUnique({
          where: { email },
        });

        if (existingUser) {
          userId = existingUser.id;
        } else {
          // V2 API uses snake_case (first_name, last_name)
          const name =
            worker.name ||
            [worker.first_name, worker.last_name].filter(Boolean).join(' ') ||
            email.split('@')[0];

          const newUser = await db.user.create({
            data: {
              email,
              name,
              emailVerified: true,
            },
          });
          userId = newUser.id;
        }

        const existingMember = await db.member.findFirst({
          where: { organizationId, userId },
        });

        if (existingMember) {
          if (!existingMember.onboardDate && worker.start_date) {
            const parsed = new Date(worker.start_date);
            const onboardDate = isNaN(parsed.getTime()) ? undefined : parsed;
            if (onboardDate) {
              await db.member.update({
                where: { id: existingMember.id },
                data: { onboardDate },
              });
            }
          }
          if (existingMember.deactivated) {
            await db.member.update({
              where: { id: existingMember.id },
              data: { deactivated: false, isActive: true, offboardDate: null },
            });
            results.reactivated++;
            results.details.push({
              email,
              status: 'reactivated',
              reason: 'Worker reactivated in Rippling',
            });
          } else {
            results.skipped++;
            results.details.push({
              email,
              status: 'skipped',
              reason: 'Already an active member',
            });
          }
        } else {
          if (
            existingUser &&
            (await MemberValidator.belongsToOtherOrganization(
              userId,
              organizationId,
            ))
          ) {
            results.skipped++;
            results.details.push({
              email,
              status: 'skipped',
              reason: OTHER_ORGANIZATION_SKIP_REASON,
            });
            continue;
          }
          const ripplingParsed = worker.start_date ? new Date(worker.start_date) : null;
          const ripplingOnboardDate = ripplingParsed && !isNaN(ripplingParsed.getTime()) ? ripplingParsed : undefined;
          await db.member.create({
            data: {
              organizationId,
              userId,
              role: 'employee',
              isActive: true,
              ...(ripplingOnboardDate ? { onboardDate: ripplingOnboardDate } : {}),
            },
          });
          results.imported++;
          results.details.push({ email, status: 'imported' });
        }
      } catch (error) {
        this.logger.error(`Error importing Rippling worker: ${error}`);
        results.errors++;
        results.details.push({
          email,
          status: 'error',
          reason: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    }

    // Deactivate members no longer in Rippling
    for (const member of allOrgMembers) {
      const memberEmail = member.user.email.toLowerCase();
      const memberDomain = memberEmail.split('@')[1];

      // Only check members whose email domain matches one of the Rippling domains
      if (!memberDomain || !ripplingDomains.has(memberDomain)) {
        continue;
      }

      if (isProtectedFromSyncDeactivation(member.role)) {
        continue;
      }

      if (!activeEmails.has(memberEmail)) {
        const isInactive = inactiveEmails.has(memberEmail);
        const reason = isInactive
          ? 'Employee is inactive in Rippling'
          : 'Employee was removed from Rippling';

        await deactivateAndCancelInvitations({
          organizationId,
          userId: member.userId,
          email: member.user.email,
          deactivate: () =>
            db.member.update({
              where: { id: member.id },
              data: { deactivated: true, isActive: false },
            }),
        });
        results.deactivated++;
        results.details.push({
          email: member.user.email,
          status: 'deactivated',
          reason,
        });
      }
    }

    this.logger.log(
      `Rippling sync complete: ${results.imported} imported, ${results.reactivated} reactivated, ${results.deactivated} deactivated, ${results.skipped} skipped, ${results.errors} errors`,
    );

    return {
      success: true,
      totalFound: workers.length,
      totalInactive: inactiveEmails.size,
      ...results,
    };
  }

  /**
   * Check if Rippling is connected for an organization
   */
  @Post('rippling/status')
  @ApiOperation({ summary: 'Get Rippling sync status' })
  @RequirePermission('integration', 'read')
  async getRipplingStatus(@OrganizationId() organizationId: string) {
    const connection = await this.connectionRepository.findBySlugAndOrg(
      'rippling',
      organizationId,
    );

    if (!connection || connection.status !== 'active') {
      return {
        connected: false,
        connectionId: null,
        lastSyncAt: null,
        nextSyncAt: null,
      };
    }

    return {
      connected: true,
      connectionId: connection.id,
      lastSyncAt: connection.lastSyncAt?.toISOString() ?? null,
      nextSyncAt: connection.nextSyncAt?.toISOString() ?? null,
    };
  }

  /**
   * Sync employees from JumpCloud
   */
  @Post('jumpcloud/employees')
  @ApiOperation({ summary: 'Sync JumpCloud employees' })
  @RequirePermission('integration', 'update')
  async syncJumpCloudEmployees(
    @OrganizationId() organizationId: string,
    @Query('connectionId') connectionId: string,
  ) {
    if (!connectionId) {
      throw new HttpException(
        'connectionId is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Get the connection
    const connection = await this.connectionRepository.findById(connectionId);
    if (!connection) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    if (connection.organizationId !== organizationId) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    // Get the provider to check the slug
    const provider = await db.integrationProvider.findUnique({
      where: { id: connection.providerId },
    });

    if (!provider || provider.slug !== 'jumpcloud') {
      throw new HttpException(
        'This endpoint only supports JumpCloud connections',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Get credentials (API key auth)
    const credentials =
      await this.credentialVaultService.getDecryptedCredentials(connectionId);

    if (!credentials?.api_key) {
      throw new HttpException(
        'No valid API key found. Please reconnect the integration.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // JumpCloud API types
    interface JumpCloudUser {
      _id: string;
      username: string;
      email: string;
      firstname?: string;
      lastname?: string;
      displayname?: string;
      department?: string;
      jobTitle?: string;
      state: 'ACTIVATED' | 'SUSPENDED' | 'STAGED' | 'PENDING_LOCK_STATE';
      activated: boolean;
      suspended: boolean;
      mfa?: { configured: boolean };
      totp_enabled?: boolean;
      created?: string;
    }

    interface JumpCloudUsersResponse {
      totalCount: number;
      results: JumpCloudUser[];
    }

    interface JumpCloudSystem {
      _id: string;
      displayName?: string;
      hostname?: string;
      os?: string;
      version?: string;
      arch?: string;
      serialNumber?: string;
      systemTimezone?: string;
      lastContact?: string;
      active?: boolean;
      agentVersion?: string;
      allowMultiFactorAuthentication?: boolean;
      allowPublicKeyAuthentication?: boolean;
      allowSshPasswordAuthentication?: boolean;
      created?: string;
      modifySSHDConfig?: boolean;
      organization?: string;
      remoteIP?: string;
    }

    interface JumpCloudSystemsResponse {
      totalCount: number;
      results: JumpCloudSystem[];
    }

    interface JumpCloudUserSystemBinding {
      id: string;
      type: 'system';
    }

    const apiKey = Array.isArray(credentials.api_key)
      ? credentials.api_key[0]
      : credentials.api_key;
    if (!apiKey) {
      throw new HttpException('API key not found', HttpStatus.BAD_REQUEST);
    }
    const users: JumpCloudUser[] = [];

    try {
      // JumpCloud API v1 uses pagination with limit/skip
      const limit = 100;
      let skip = 0;
      let hasMore = true;

      while (hasMore) {
        const url = new URL('https://console.jumpcloud.com/api/systemusers');
        url.searchParams.set('limit', String(limit));
        url.searchParams.set('skip', String(skip));
        url.searchParams.set('sort', 'email');

        const response = await fetch(url.toString(), {
          headers: {
            'x-api-key': apiKey,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
        });

        if (!response.ok) {
          if (response.status === 401) {
            throw new HttpException(
              'JumpCloud API key is invalid. Please reconnect.',
              HttpStatus.UNAUTHORIZED,
            );
          }
          const errorText = await response.text();
          this.logger.error(
            `JumpCloud API error: ${response.status} ${response.statusText} - ${errorText}`,
          );
          throw new HttpException(
            'Failed to fetch users from JumpCloud',
            HttpStatus.BAD_GATEWAY,
          );
        }

        const data: JumpCloudUsersResponse = await response.json();

        if (data.results && data.results.length > 0) {
          users.push(...data.results);
          skip += data.results.length;

          if (data.results.length < limit || skip >= data.totalCount) {
            hasMore = false;
          }
        } else {
          hasMore = false;
        }
      }
    } catch (error) {
      if (error instanceof HttpException) throw error;
      this.logger.error(`Error fetching JumpCloud users: ${error}`);
      throw new HttpException(
        'Failed to fetch users from JumpCloud',
        HttpStatus.BAD_GATEWAY,
      );
    }

    const syncVariables = (connection.variables || {}) as Record<
      string,
      unknown
    >;
    const excludedTerms = parseSyncFilterTerms(
      syncVariables.sync_excluded_emails,
    );
    const filteredUsers =
      excludedTerms.length === 0
        ? users
        : users.filter(
            (user) =>
              !matchesSyncFilterTerms(user.email.toLowerCase(), excludedTerms),
          );

    this.logger.log(
      `JumpCloud sync excluded filter kept ${filteredUsers.length}/${users.length} users`,
    );

    // Fetch all systems from JumpCloud
    const systems: JumpCloudSystem[] = [];
    try {
      const sysLimit = 100;
      let sysSkip = 0;
      let sysHasMore = true;

      while (sysHasMore) {
        const sysUrl = new URL('https://console.jumpcloud.com/api/systems');
        sysUrl.searchParams.set('limit', String(sysLimit));
        sysUrl.searchParams.set('skip', String(sysSkip));

        const sysResponse = await fetch(sysUrl.toString(), {
          headers: {
            'x-api-key': apiKey,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
        });

        if (sysResponse.ok) {
          const sysData: JumpCloudSystemsResponse = await sysResponse.json();
          if (sysData.results && sysData.results.length > 0) {
            systems.push(...sysData.results);
            sysSkip += sysData.results.length;
            if (
              sysData.results.length < sysLimit ||
              sysSkip >= sysData.totalCount
            ) {
              sysHasMore = false;
            }
          } else {
            sysHasMore = false;
          }
        } else {
          this.logger.warn(
            'Failed to fetch JumpCloud systems, continuing without device info',
          );
          sysHasMore = false;
        }
      }
      this.logger.log(`Fetched ${systems.length} systems from JumpCloud`);
    } catch (error) {
      this.logger.warn(`Error fetching JumpCloud systems: ${error}`);
    }

    // Create a map of system ID to system details
    const systemsById = new Map(systems.map((s) => [s._id, s]));

    // Fetch user-to-system bindings for each user
    const userDevices = new Map<string, JumpCloudSystem[]>();

    for (const user of filteredUsers) {
      try {
        const bindingsUrl = new URL(
          `https://console.jumpcloud.com/api/v2/users/${user._id}/systems`,
        );

        const bindingsResponse = await fetch(bindingsUrl.toString(), {
          headers: {
            'x-api-key': apiKey,
            Accept: 'application/json',
          },
        });

        if (bindingsResponse.ok) {
          const bindings: JumpCloudUserSystemBinding[] =
            await bindingsResponse.json();
          const userSystems = bindings
            .map((b) => systemsById.get(b.id))
            .filter((s): s is JumpCloudSystem => s !== undefined);
          if (userSystems.length > 0) {
            userDevices.set(user._id, userSystems);
          }
        }
      } catch {
        // Ignore binding fetch errors for individual users
      }
    }

    this.logger.log(`Found device bindings for ${userDevices.size} users`);

    // Helper to get full name
    const getFullName = (user: JumpCloudUser): string => {
      if (user.displayname) return user.displayname;
      const parts = [user.firstname, user.lastname].filter(Boolean);
      if (parts.length > 0) return parts.join(' ');
      return user.username;
    };

    // Filter to active users (exclude staged and suspended)
    const allActiveUsers = users.filter(
      (u) => u.state === 'ACTIVATED' && u.activated && !u.suspended,
    );
    const activeUsers =
      excludedTerms.length === 0
        ? allActiveUsers
        : allActiveUsers.filter(
            (user) =>
              !matchesSyncFilterTerms(user.email.toLowerCase(), excludedTerms),
          );
    const suspendedEmails = new Set(
      users
        .filter((u) => u.suspended || u.state === 'SUSPENDED')
        .map((u) => u.email.toLowerCase()),
    );
    const activeEmails = new Set(
      allActiveUsers.map((u) => u.email.toLowerCase()),
    );

    this.logger.log(
      `Found ${activeUsers.length} active users to sync (${allActiveUsers.length} total active before exclusions) and ${suspendedEmails.size} suspended users in JumpCloud`,
    );

    // Import users into the organization
    const results = {
      imported: 0,
      skipped: 0,
      deactivated: 0,
      reactivated: 0,
      errors: 0,
      totalDevices: systems.length,
      usersWithDevices: userDevices.size,
      details: [] as Array<{
        email: string;
        status:
          | 'imported'
          | 'skipped'
          | 'deactivated'
          | 'reactivated'
          | 'error';
        reason?: string;
        devices?: Array<{
          id: string;
          name: string;
          os: string;
          lastContact?: string;
        }>;
      }>,
    };

    // Helper to get devices for a user
    const getUserDeviceDetails = (userId: string) => {
      const devices = userDevices.get(userId);
      if (!devices || devices.length === 0) return undefined;
      return devices.map((d) => ({
        id: d._id,
        name: d.displayName || d.hostname || 'Unknown Device',
        os: d.os ? `${d.os} ${d.version || ''}`.trim() : 'Unknown OS',
        lastContact: d.lastContact,
      }));
    };

    for (const jcUser of activeUsers) {
      // Normalize email to lowercase for consistent database operations
      // This matches how we build suspendedEmails and activeEmails sets
      const normalizedEmail = jcUser.email.toLowerCase();

      try {
        // Check if user already exists
        const existingUser = await db.user.findUnique({
          where: { email: normalizedEmail },
        });

        let userId: string;

        if (existingUser) {
          userId = existingUser.id;
        } else {
          // Create new user
          const newUser = await db.user.create({
            data: {
              email: normalizedEmail,
              name: getFullName(jcUser),
              emailVerified: true,
            },
          });
          userId = newUser.id;
        }

        // Get device info for this user
        const deviceDetails = getUserDeviceDetails(jcUser._id);

        // Check if member already exists in this org
        const existingMember = await db.member.findFirst({
          where: {
            organizationId,
            userId,
          },
        });

        if (existingMember) {
          if (!existingMember.onboardDate && jcUser.created) {
            const parsed = new Date(jcUser.created);
            const onboardDate = isNaN(parsed.getTime()) ? undefined : parsed;
            if (onboardDate) {
              await db.member.update({
                where: { id: existingMember.id },
                data: { onboardDate },
              });
            }
          }
          if (existingMember.deactivated) {
            await db.member.update({
              where: { id: existingMember.id },
              data: { deactivated: false, isActive: true, offboardDate: null },
            });
            results.reactivated++;
            results.details.push({
              email: normalizedEmail,
              status: 'reactivated',
              reason: 'User is active again in JumpCloud',
              devices: deviceDetails,
            });
          } else {
            results.skipped++;
            results.details.push({
              email: normalizedEmail,
              status: 'skipped',
              reason: 'Already a member',
              devices: deviceDetails,
            });
          }
          continue;
        }

        // JumpCloud lists whatever addresses its admin adds, which proves
        // nothing to someone active in another organization: they join only
        // by accepting an invitation.
        if (
          existingUser &&
          (await MemberValidator.belongsToOtherOrganization(
            userId,
            organizationId,
          ))
        ) {
          results.skipped++;
          results.details.push({
            email: normalizedEmail,
            status: 'skipped',
            reason: OTHER_ORGANIZATION_SKIP_REASON,
            devices: deviceDetails,
          });
          continue;
        }

        // Create member - always as employee, admins can be promoted manually
        const jcParsed = jcUser.created ? new Date(jcUser.created) : null;
        const jcOnboardDate = jcParsed && !isNaN(jcParsed.getTime()) ? jcParsed : undefined;
        await db.member.create({
          data: {
            organizationId,
            userId,
            role: 'employee',
            isActive: true,
            ...(jcOnboardDate ? { onboardDate: jcOnboardDate } : {}),
          },
        });

        results.imported++;
        results.details.push({
          email: normalizedEmail,
          status: 'imported',
          devices: deviceDetails,
        });
      } catch (error) {
        this.logger.error(`Error importing JumpCloud user: ${error}`);
        results.errors++;
        results.details.push({
          email: normalizedEmail,
          status: 'error',
          reason: error instanceof Error ? error.message : 'Unknown error',
          devices: getUserDeviceDetails(jcUser._id),
        });
      }
    }

    // Deactivate members who are suspended OR deleted in JumpCloud
    const allOrgMembers = await db.member.findMany({
      where: {
        organizationId,
        deactivated: false,
      },
      include: {
        user: true,
      },
    });

    // Get the domains from ALL users (including suspended) to track which domains JumpCloud manages
    // This ensures members get deactivated even when an entire domain has no active users
    const jcDomains = new Set(
      users.map((u) => u.email.split('@')[1]?.toLowerCase()),
    );

    for (const member of allOrgMembers) {
      const memberEmail = member.user.email.toLowerCase();
      const memberDomain = memberEmail.split('@')[1];
      const memberRoles = member.role
        .split(',')
        .map((role) => role.trim().toLowerCase());

      // Only check members whose email domain matches the JumpCloud domain
      if (!memberDomain || !jcDomains.has(memberDomain)) {
        continue;
      }

      // Safety guard: never auto-deactivate privileged members via sync.
      // This prevents org lockouts when identity data is partial/misaligned.
      if (
        memberRoles.includes('owner') ||
        memberRoles.includes('admin') ||
        memberRoles.includes('auditor')
      ) {
        continue;
      }

      // If this member's email is suspended OR not in the active list, deactivate them
      const isSuspended = suspendedEmails.has(memberEmail);
      const isDeleted =
        !activeEmails.has(memberEmail) && !suspendedEmails.has(memberEmail);

      if (isSuspended || isDeleted) {
        try {
          await deactivateAndCancelInvitations({
            organizationId,
            userId: member.userId,
            email: member.user.email,
            deactivate: () =>
              db.member.update({
                where: { id: member.id },
                data: { deactivated: true, isActive: false },
              }),
          });
          results.deactivated++;
          results.details.push({
            email: member.user.email,
            status: 'deactivated',
            reason: isSuspended
              ? 'User is suspended in JumpCloud'
              : 'User was removed from JumpCloud',
          });
        } catch (error) {
          this.logger.error(`Error deactivating member: ${error}`);
        }
      }
    }

    this.logger.log(
      `JumpCloud sync complete: ${results.imported} imported, ${results.reactivated} reactivated, ${results.deactivated} deactivated, ${results.skipped} skipped, ${results.errors} errors`,
    );

    return {
      success: true,
      totalFound: activeUsers.length,
      totalSuspended: suspendedEmails.size,
      ...results,
    };
  }

  /**
   * Check if JumpCloud is connected for an organization
   */
  @Post('jumpcloud/status')
  @ApiOperation({ summary: 'Get JumpCloud sync status' })
  @RequirePermission('integration', 'read')
  async getJumpCloudStatus(@OrganizationId() organizationId: string) {
    const connection = await this.connectionRepository.findBySlugAndOrg(
      'jumpcloud',
      organizationId,
    );

    if (!connection || connection.status !== 'active') {
      return {
        connected: false,
        connectionId: null,
        lastSyncAt: null,
        nextSyncAt: null,
      };
    }

    return {
      connected: true,
      connectionId: connection.id,
      lastSyncAt: connection.lastSyncAt?.toISOString() ?? null,
      nextSyncAt: connection.nextSyncAt?.toISOString() ?? null,
    };
  }

  /**
   * Get the current employee sync provider for an organization
   */
  @Get('employee-sync-provider')
  @ApiOperation({ summary: 'Get the currently configured employee sync provider' })
  @RequirePermission('integration', 'read')
  async getEmployeeSyncProvider(@OrganizationId() organizationId: string) {
    const org = await db.organization.findUnique({
      where: { id: organizationId },
      select: { employeeSyncProvider: true },
    });

    if (!org) {
      throw new HttpException('Organization not found', HttpStatus.NOT_FOUND);
    }

    // Clear stale provider for integrations that have been removed
    if (org.employeeSyncProvider === 'ramp') {
      await db.organization.update({
        where: { id: organizationId },
        data: { employeeSyncProvider: null },
      });
      return { provider: null };
    }

    return {
      provider: org.employeeSyncProvider,
    };
  }

  /**
   * Set the employee sync provider for an organization
   */
  @Post('employee-sync-provider')
  @ApiOperation({ summary: 'Set the employee sync provider' })
  @ApiBody({ type: SetEmployeeSyncProviderDto })
  @RequirePermission('integration', 'update')
  async setEmployeeSyncProvider(
    @OrganizationId() organizationId: string,
    @Body() body: SetEmployeeSyncProviderDto,
  ) {
    const { provider } = body;

    // Validate provider if set
    if (provider) {
      const allManifests = registry.getActiveManifests();
      const validProviders = allManifests
        .filter((m) => m.capabilities?.includes('sync'))
        .map((m) => m.id);
      if (!validProviders.includes(provider)) {
        throw new HttpException(
          `Invalid provider. Must be one of: ${validProviders.join(', ')}`,
          HttpStatus.BAD_REQUEST,
        );
      }

      // Check if the provider is actually connected
      const connection = await this.connectionRepository.findBySlugAndOrg(
        provider,
        organizationId,
      );

      if (!connection || connection.status !== 'active') {
        throw new HttpException(
          `Provider ${provider} is not connected`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    await db.organization.update({
      where: { id: organizationId },
      data: { employeeSyncProvider: provider },
    });

    this.logger.log(
      `Set employee sync provider to ${provider || 'none'} for org ${organizationId}`,
    );

    return {
      success: true,
      provider,
    };
  }

  /**
   * Get the current device sync provider for an organization
   */
  @Get('device-sync-provider')
  @ApiOperation({ summary: 'Get the currently configured device sync provider' })
  @RequirePermission('integration', 'read')
  async getDeviceSyncProvider(@OrganizationId() organizationId: string) {
    const org = await db.organization.findUnique({
      where: { id: organizationId },
      select: { deviceSyncProvider: true },
    });

    if (!org) {
      throw new HttpException('Organization not found', HttpStatus.NOT_FOUND);
    }

    return { provider: org.deviceSyncProvider };
  }

  /**
   * Set the device sync provider for an organization
   */
  @Post('device-sync-provider')
  @ApiOperation({ summary: 'Set the device sync provider' })
  @RequirePermission('integration', 'update')
  async setDeviceSyncProvider(
    @OrganizationId() organizationId: string,
    @Body() body: { provider: string | null },
  ) {
    // Only an explicit string (set) or null (clear) are valid. Reject anything
    // else — non-string, or blank/whitespace — with a 400 rather than silently
    // coercing it to null and clearing the org's configured provider.
    const rawProvider = body?.provider;
    if (
      rawProvider !== null &&
      (typeof rawProvider !== 'string' || rawProvider.trim().length === 0)
    ) {
      throw new HttpException(
        'provider must be a non-empty string or null',
        HttpStatus.BAD_REQUEST,
      );
    }
    const provider = rawProvider === null ? null : rawProvider.trim();

    if (provider) {
      const allManifests = registry.getActiveManifests();
      const validProviders = allManifests
        .filter((m) => m.capabilities?.includes('device_sync'))
        .map((m) => m.id);
      if (!validProviders.includes(provider)) {
        throw new HttpException(
          `Invalid device sync provider. Must be one of: ${validProviders.join(', ')}`,
          HttpStatus.BAD_REQUEST,
        );
      }

      const connection = await this.connectionRepository.findBySlugAndOrg(
        provider,
        organizationId,
      );

      if (!connection || connection.status !== 'active') {
        throw new HttpException(
          `Provider ${provider} is not connected`,
          HttpStatus.BAD_REQUEST,
        );
      }
    }

    await db.organization.update({
      where: { id: organizationId },
      data: { deviceSyncProvider: provider },
    });

    this.logger.log(
      `Set device sync provider to ${provider || 'none'} for org ${organizationId}`,
    );

    return { success: true, provider };
  }

  // ============================================================================
  // Dynamic sync endpoints (for dynamic integrations with syncDefinition)
  // ============================================================================

  /**
   * Get all providers that support employee sync (both code-based and dynamic).
   * Used by the frontend to render the provider selector dynamically.
   */
  @Get('available-providers')
  @ApiOperation({ summary: 'List sync providers available to the org' })
  @RequirePermission('integration', 'read')
  async getAvailableSyncProviders(
    @OrganizationId() organizationId: string,
    @Query('syncType') syncType?: 'employee' | 'device',
  ) {
    const capability = syncType === 'device' ? 'device_sync' : 'sync';
    const allManifests = registry.getActiveManifests();
    const syncProviders = allManifests.filter((m) =>
      m.capabilities?.includes(capability),
    );

    // One batched query for every provider's connections (newest first), then
    // resolve per-provider status in memory — avoids N (to 2N) point lookups.
    const orgConnections = await db.integrationConnection.findMany({
      where: {
        organizationId,
        provider: { slug: { in: syncProviders.map((m) => m.id) } },
      },
      select: {
        id: true,
        status: true,
        lastSyncAt: true,
        nextSyncAt: true,
        provider: { select: { slug: true } },
      },
      orderBy: { updatedAt: 'desc' },
    });
    const connectionsBySlug = new Map<string, typeof orgConnections>();
    for (const conn of orgConnections) {
      const slug = conn.provider.slug;
      const list = connectionsBySlug.get(slug);
      if (list) list.push(conn);
      else connectionsBySlug.set(slug, [conn]);
    }

    const results = syncProviders.map((m) => {
      const conns = connectionsBySlug.get(m.id) ?? [];
      const connection = conns.find((c) => c.status === 'active');
      // No active connection: surface a broken (errored) one so the UI can
      // prompt a reconnect instead of silently hiding sync for the provider.
      // Multiple rows can exist per (org, provider) — reconnects create new
      // rows — so the LATEST row decides: a newer 'disconnected' row means
      // the user chose to disconnect, and a stale older 'error' row must
      // not resurface a reconnect hint.
      const latestConnection = connection ? null : (conns[0] ?? null);
      return {
        slug: m.id,
        name: m.name,
        logoUrl: m.logoUrl,
        connected: !!connection,
        connectionStatus: connection
          ? ('active' as const)
          : latestConnection?.status === 'error'
            ? ('error' as const)
            : null,
        connectionId: connection?.id ?? null,
        lastSyncAt: connection?.lastSyncAt?.toISOString() ?? null,
        nextSyncAt: connection?.nextSyncAt?.toISOString() ?? null,
      };
    });

    return { providers: results };
  }

  /**
   * Generic sync endpoint for dynamic integrations.
   * Runs the syncDefinition (DSL/code steps) and processes the resulting employees.
   *
   * NOTE: This route uses :providerSlug param. NestJS matches routes in order,
   * so the hardcoded routes above (google-workspace/employees, etc.) take priority.
   * This only matches for slugs that don't match the 4 built-in providers.
   */
  @Post('dynamic/:providerSlug/employees')
  @ApiOperation({ summary: 'Sync employees for a dynamic provider' })
  @RequirePermission('integration', 'update')
  async syncDynamicProviderEmployees(
    @OrganizationId() organizationId: string,
    @Param('providerSlug') providerSlug: string,
    @Query('connectionId') connectionId: string,
  ) {
    if (!connectionId) {
      throw new HttpException(
        'connectionId is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    this.logger.log(
      `[DynamicSync] Starting sync for provider="${providerSlug}" connection="${connectionId}" org="${organizationId}"`,
    );

    // 1. Validate connection
    const connection = await this.connectionRepository.findById(connectionId);
    if (!connection || connection.organizationId !== organizationId) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    // 2. Get manifest from registry — must have 'sync' capability
    const manifest = getManifest(providerSlug);
    if (!manifest) {
      throw new HttpException(
        `Integration "${providerSlug}" not found`,
        HttpStatus.NOT_FOUND,
      );
    }
    if (!manifest.capabilities?.includes('sync')) {
      throw new HttpException(
        `Integration "${providerSlug}" does not support sync`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 3. Get dynamic integration — must have syncDefinition
    const dynamicIntegration =
      await this.dynamicIntegrationRepo.findBySlug(providerSlug);
    if (!dynamicIntegration?.syncDefinition) {
      throw new HttpException(
        `Integration "${providerSlug}" has no sync definition`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 4. Get & refresh credentials
    let credentials =
      await this.credentialVaultService.getDecryptedCredentials(connectionId);
    if (!credentials) {
      throw new HttpException(
        'No valid credentials found. Please reconnect the integration.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Try to refresh OAuth token if applicable
    if (manifest.auth.type === 'oauth2' && credentials.refresh_token) {
      const oauthConfig = manifest.auth.config;
      try {
        const oauthCredentials =
          await this.oauthCredentialsService.getCredentials(
            providerSlug,
            organizationId,
          );
        if (oauthCredentials) {
          const newToken = await this.credentialVaultService.refreshOAuthTokens(
            connectionId,
            {
              tokenUrl: oauthConfig.tokenUrl,
              refreshUrl: oauthConfig.refreshUrl,
              clientId: oauthCredentials.clientId,
              clientSecret: oauthCredentials.clientSecret,
              clientAuthMethod: oauthConfig.clientAuthMethod,
              scope: oauthCredentials.scopes.join(' '),
              tokenParams: oauthConfig.tokenParams,
            },
          );
          if (newToken) {
            credentials =
              await this.credentialVaultService.getDecryptedCredentials(
                connectionId,
              );
          }
        }
      } catch (refreshError) {
        this.logger.warn(
          `Token refresh failed for ${providerSlug}, trying with existing token: ${refreshError}`,
        );
      }
    }

    const accessToken = credentials?.access_token;
    this.logger.log(
      `[DynamicSync] Credentials ready for "${providerSlug}" (auth=${manifest.auth.type}, hasToken=${!!accessToken})`,
    );

    // 5. Create a sync run record (same table as check runs — agent reads both the same way)
    const syncRun = await this.checkRunRepo.create({
      connectionId,
      checkId: `sync:${providerSlug}`,
      checkName: `Employee Sync: ${manifest.name}`,
    });

    // 6. Create CheckContext with logging that captures to the run
    const { ctx, getResults } = createCheckContext({
      manifest,
      accessToken: typeof accessToken === 'string' ? accessToken : undefined,
      credentials: (credentials ?? {}) as Record<string, string>,
      variables: ((connection.variables as Record<string, unknown>) ??
        {}) as Record<string, string | boolean | number | string[]>,
      connectionId,
      organizationId,
      metadata: (connection.metadata as Record<string, unknown>) ?? {},
      logger: {
        info: (msg, data) => this.logger.log(msg, data),
        warn: (msg, data) => this.logger.warn(msg, data),
        error: (msg, data) => this.logger.error(msg, data),
      },
    });

    try {
      // 7. Run sync definition → get SyncEmployee[]
      const syncDefinition =
        dynamicIntegration.syncDefinition as unknown as SyncDefinition;
      const syncRunner = interpretDeclarativeSync({
        definition: syncDefinition,
      });

      const employees = await syncRunner.run(ctx);

      this.logger.log(
        `[DynamicSync] Sync definition produced ${employees.length} employees for "${providerSlug}"`,
      );

      // Resolve the org's configured include/exclude email filter from the
      // connection variables. This lets dynamic providers (e.g. Microsoft
      // Entra ID) limit which users are synced via the same
      // sync_user_filter_mode / sync_excluded_emails / sync_included_emails
      // variables that Google Workspace and JumpCloud already honor. Absent
      // those variables this resolves to 'all' (import everyone — unchanged).
      const syncFilter = resolveSyncEmployeeFilter(
        (connection.variables as Record<string, unknown>) ?? {},
      );
      this.logger.log(
        `[DynamicSync] Employee filter mode="${syncFilter.mode}" excluded=${syncFilter.excludedTerms.length} included=${syncFilter.includedTerms.length} for "${providerSlug}"`,
      );

      // 8. Process employees via generic service
      const result = await this.genericSyncService.processEmployees({
        organizationId,
        employees,
        options: {
          providerName: manifest.name,
          // `SyncDefinition` (from @trycompai/integration-platform) doesn't
          // declare `isDirectorySource`, but the underlying Prisma JSON value
          // may carry it. Structural cast lets us read the optional flag
          // with a safe `?? false` fallback.
          isDirectorySource:
            (syncDefinition as { isDirectorySource?: boolean })
              .isDirectorySource ?? false,
          syncFilter,
        },
      });

      // 9. Persist execution logs + results to the run record
      const executionLogs = getResults().logs.map((log) => ({
        level: log.level,
        message: log.message,
        ...(log.data ? { data: log.data } : {}),
        timestamp: log.timestamp.toISOString(),
      }));

      const startTime = syncRun.startedAt?.getTime() || Date.now();
      await this.checkRunRepo.complete(syncRun.id, {
        status: result.errors > 0 ? 'failed' : 'success',
        durationMs: Date.now() - startTime,
        totalChecked: result.totalFound,
        passedCount: result.imported + result.reactivated,
        failedCount: result.errors,
        logs:
          executionLogs.length > 0
            ? (executionLogs as unknown as Prisma.InputJsonValue)
            : undefined,
      });

      this.logger.log(
        `[DynamicSync] Sync complete for "${providerSlug}": imported=${result.imported} skipped=${result.skipped} deactivated=${result.deactivated} reactivated=${result.reactivated} errors=${result.errors}`,
      );

      return {
        ...result,
        syncRunId: syncRun.id,
      };
    } catch (error) {
      // Persist error + whatever logs were captured before the failure
      const executionLogs = getResults().logs.map((log) => ({
        level: log.level,
        message: log.message,
        ...(log.data ? { data: log.data } : {}),
        timestamp: log.timestamp.toISOString(),
      }));

      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;

      const startTime = syncRun.startedAt?.getTime() || Date.now();
      await this.checkRunRepo.complete(syncRun.id, {
        status: 'failed',
        durationMs: Date.now() - startTime,
        totalChecked: 0,
        passedCount: 0,
        failedCount: 0,
        errorMessage,
        logs: [
          ...executionLogs,
          {
            level: 'error',
            message: `Sync execution failed: ${errorMessage}`,
            ...(errorStack ? { data: { stack: errorStack } } : {}),
            timestamp: new Date().toISOString(),
          },
        ] as unknown as Prisma.InputJsonValue,
      });

      this.logger.error(
        `[DynamicSync] Sync failed for "${providerSlug}": ${errorMessage}`,
      );

      throw new HttpException(
        {
          message: `Sync execution failed: ${errorMessage}`,
          syncRunId: syncRun.id,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  /**
   * Generic device sync endpoint for dynamic integrations.
   * Runs the deviceSyncDefinition (DSL/code steps) and processes the resulting devices.
   */
  @Post('dynamic/:providerSlug/devices')
  @ApiOperation({ summary: 'Sync devices for a dynamic provider' })
  @RequirePermission('integration', 'update')
  async syncDynamicProviderDevices(
    @OrganizationId() organizationId: string,
    @Param('providerSlug') providerSlug: string,
    @Query('connectionId') connectionId: string,
  ) {
    if (!connectionId) {
      throw new HttpException(
        'connectionId is required',
        HttpStatus.BAD_REQUEST,
      );
    }

    this.logger.log(
      `[DeviceSync] Starting sync for provider="${providerSlug}" connection="${connectionId}" org="${organizationId}"`,
    );

    // 1. Validate connection
    const connection = await this.connectionRepository.findById(connectionId);
    if (!connection || connection.organizationId !== organizationId) {
      throw new HttpException('Connection not found', HttpStatus.NOT_FOUND);
    }

    // Verify the connection actually belongs to the requested provider, so a
    // connectionId for one provider can't be driven through another's manifest
    // and sync logic.
    const expectedProvider = await db.integrationProvider.findUnique({
      where: { slug: providerSlug },
      select: { id: true },
    });
    if (!expectedProvider || connection.providerId !== expectedProvider.id) {
      throw new HttpException(
        `Connection does not belong to provider "${providerSlug}"`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 2. Get manifest from registry — must have 'device_sync' capability
    const manifest = getManifest(providerSlug);
    if (!manifest) {
      throw new HttpException(
        `Integration "${providerSlug}" not found`,
        HttpStatus.NOT_FOUND,
      );
    }
    if (!manifest.capabilities?.includes('device_sync')) {
      throw new HttpException(
        `Integration "${providerSlug}" does not support device sync`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 3. Get dynamic integration — must have deviceSyncDefinition
    const dynamicIntegration =
      await this.dynamicIntegrationRepo.findBySlug(providerSlug);
    if (!dynamicIntegration?.deviceSyncDefinition) {
      throw new HttpException(
        `Integration "${providerSlug}" has no device sync definition`,
        HttpStatus.BAD_REQUEST,
      );
    }

    // 4. Get & refresh credentials
    let credentials =
      await this.credentialVaultService.getDecryptedCredentials(connectionId);
    if (!credentials) {
      throw new HttpException(
        'No valid credentials found. Please reconnect the integration.',
        HttpStatus.UNAUTHORIZED,
      );
    }

    // Try to refresh OAuth token if applicable
    if (manifest.auth.type === 'oauth2' && credentials.refresh_token) {
      const oauthConfig = manifest.auth.config;
      try {
        const oauthCredentials =
          await this.oauthCredentialsService.getCredentials(
            providerSlug,
            organizationId,
          );
        if (oauthCredentials) {
          const newToken = await this.credentialVaultService.refreshOAuthTokens(
            connectionId,
            {
              tokenUrl: oauthConfig.tokenUrl,
              refreshUrl: oauthConfig.refreshUrl,
              clientId: oauthCredentials.clientId,
              clientSecret: oauthCredentials.clientSecret,
              clientAuthMethod: oauthConfig.clientAuthMethod,
            },
          );
          if (newToken) {
            credentials =
              await this.credentialVaultService.getDecryptedCredentials(
                connectionId,
              );
          }
        }
      } catch (refreshError) {
        this.logger.warn(
          `Token refresh failed for ${providerSlug}, trying with existing token: ${refreshError}`,
        );
      }
    }

    const accessToken = credentials?.access_token;
    this.logger.log(
      `[DeviceSync] Credentials ready for "${providerSlug}" (auth=${manifest.auth.type}, hasToken=${!!accessToken})`,
    );

    // 5. Create a sync run record
    const syncRun = await this.checkRunRepo.create({
      connectionId,
      checkId: `device-sync:${providerSlug}`,
      checkName: `Device Sync: ${manifest.name}`,
    });

    // 6. Create CheckContext with logging that captures to the run
    const { ctx, getResults } = createCheckContext({
      manifest,
      accessToken: typeof accessToken === 'string' ? accessToken : undefined,
      credentials: (credentials ?? {}) as Record<string, string>,
      variables: ((connection.variables as Record<string, unknown>) ??
        {}) as Record<string, string | boolean | number | string[]>,
      connectionId,
      organizationId,
      metadata: (connection.metadata as Record<string, unknown>) ?? {},
      logger: {
        info: (msg, data) => this.logger.log(msg, data),
        warn: (msg, data) => this.logger.warn(msg, data),
        error: (msg, data) => this.logger.error(msg, data),
      },
    });

    try {
      // 7. Run device sync definition → get validated device list
      const syncDefinition =
        dynamicIntegration.deviceSyncDefinition as unknown as SyncDefinition;
      const syncRunner = interpretDeclarativeDeviceSync({
        definition: syncDefinition,
      });

      const validDevices = await syncRunner.run(ctx);

      this.logger.log(
        `[DeviceSync] Device sync definition produced ${validDevices.length} valid devices for "${providerSlug}"`,
      );

      // 8. Process devices via generic service
      const result = await this.genericDeviceSyncService.processDevices({
        organizationId,
        connectionId,
        devices: validDevices,
        options: {
          providerName: manifest.name,
          isDirectorySource:
            (syncDefinition as { isDirectorySource?: boolean })
              .isDirectorySource ?? false,
        },
      });

      // 9. Persist execution logs + results to the run record
      const executionLogs = getResults().logs.map((log) => ({
        level: log.level,
        message: log.message,
        ...(log.data ? { data: log.data } : {}),
        timestamp: log.timestamp.toISOString(),
      }));

      const startTime = syncRun.startedAt?.getTime() || Date.now();
      await this.checkRunRepo.complete(syncRun.id, {
        status: result.errors > 0 ? 'failed' : 'success',
        durationMs: Date.now() - startTime,
        totalChecked: result.totalFound,
        passedCount: result.imported + result.updated,
        failedCount: result.errors,
        logs:
          executionLogs.length > 0
            ? (executionLogs as unknown as Prisma.InputJsonValue)
            : undefined,
      });

      // Record that a device sync ran so the People → Devices selector can show
      // "Last synced" (mirrors the employee sync path).
      await this.connectionRepository.update(connectionId, {
        lastSyncAt: new Date(),
      });

      this.logger.log(
        `[DeviceSync] Sync complete for "${providerSlug}": imported=${result.imported} updated=${result.updated} removed=${result.removed} skipped=${result.skipped} errors=${result.errors}`,
      );

      return {
        ...result,
        syncRunId: syncRun.id,
      };
    } catch (error) {
      // Persist error + whatever logs were captured before the failure
      const executionLogs = getResults().logs.map((log) => ({
        level: log.level,
        message: log.message,
        ...(log.data ? { data: log.data } : {}),
        timestamp: log.timestamp.toISOString(),
      }));

      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const errorStack = error instanceof Error ? error.stack : undefined;

      const startTime = syncRun.startedAt?.getTime() || Date.now();
      await this.checkRunRepo.complete(syncRun.id, {
        status: 'failed',
        durationMs: Date.now() - startTime,
        totalChecked: 0,
        passedCount: 0,
        failedCount: 0,
        errorMessage,
        logs: [
          ...executionLogs,
          {
            level: 'error',
            message: `Device sync execution failed: ${errorMessage}`,
            ...(errorStack ? { data: { stack: errorStack } } : {}),
            timestamp: new Date().toISOString(),
          },
        ] as unknown as Prisma.InputJsonValue,
      });

      this.logger.error(
        `[DeviceSync] Sync failed for "${providerSlug}": ${errorMessage}`,
      );

      throw new HttpException(
        {
          message: `Device sync execution failed: ${errorMessage}`,
          syncRunId: syncRun.id,
        },
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }
}
