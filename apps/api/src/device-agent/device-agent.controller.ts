import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Head,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
  Response,
  StreamableFile,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBody,
  ApiOperation,
  ApiResponse,
  ApiSecurity,
  ApiTags,
} from '@nestjs/swagger';
import { SkipAuditLog } from '../audit/skip-audit-log.decorator';
import {
  AuthContext,
  OrganizationId,
  UserId,
} from '../auth/auth-context.decorator';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard } from '../auth/permission.guard';
import { Public } from '../auth/public.decorator';
import { RequirePermission } from '../auth/require-permission.decorator';
import { SkipOrgCheck } from '../auth/skip-org-check.decorator';
import type { AuthContext as AuthContextType, AuthenticatedRequest } from '../auth/types';
import { boundOrganizationId } from './bound-organization';
import { DeviceAgentAuthService } from './device-agent-auth.service';
import { DeviceAgentService } from './device-agent.service';
import { AuthCodeDto } from './dto/auth-code.dto';
import { AuthConsentDto } from './dto/auth-consent.dto';
import { CheckInDto } from './dto/check-in.dto';
import { ExchangeCodeDto } from './dto/exchange-code.dto';
import { RegisterDeviceDto } from './dto/register-device.dto';
import { DEVICE_AGENT_OPERATIONS } from './schemas/device-agent-operations';
import { DOWNLOAD_MAC_AGENT_RESPONSES } from './schemas/download-mac-agent.responses';
import { DOWNLOAD_WINDOWS_AGENT_RESPONSES } from './schemas/download-windows-agent.responses';
import type { Response as ExpressResponse } from 'express';
import type { Request as ExpressRequest } from 'express';

/** The request's session credentials as Web API Headers, for better-auth. */
function sessionHeaders(req: ExpressRequest): Headers {
  const headers = new Headers();
  const authHeader = req.headers['authorization'];
  if (authHeader) headers.set('authorization', authHeader);
  const cookieHeader = req.headers['cookie'];
  if (cookieHeader) headers.set('cookie', cookieHeader);
  return headers;
}

@ApiTags('Device Agent')
@Controller({ path: 'device-agent', version: '1' })
export class DeviceAgentController {
  constructor(
    private readonly deviceAgentService: DeviceAgentService,
    private readonly deviceAgentAuthService: DeviceAgentAuthService,
  ) {}

  // --- Public endpoints (no auth) ---

  @Post('exchange-code')
  @Public()
  @ApiOperation({
    summary: 'Exchange an auth code for device credentials',
    description:
      'Exchange a device-agent auth code and its PKCE code_verifier for a device session. Codes without a matching verifier are refused.',
  })
  @ApiBody({ type: ExchangeCodeDto })
  async exchangeCode(@Body() dto: ExchangeCodeDto) {
    return this.deviceAgentAuthService.exchangeCode({
      code: dto.code,
      codeVerifier: dto.code_verifier,
    });
  }

  @Get('updates/:filename')
  @Public()
  @ApiOperation({ summary: 'Download a device-agent update' })
  async getUpdateFile(
    @Param('filename') filename: string,
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    const result = await this.deviceAgentService.getUpdateFile({ filename });

    if (result.kind === 'redirect') {
      res.set({ 'Cache-Control': 'no-store' });
      res.redirect(302, result.url);
      return;
    }

    res.set({
      'Content-Type': result.contentType,
      'Cache-Control': 'public, max-age=300',
      ...(result.contentLength
        ? { 'Content-Length': result.contentLength.toString() }
        : {}),
    });

    return new StreamableFile(result.stream);
  }

  @Head('updates/:filename')
  @Public()
  @ApiOperation({ summary: "Check a device-agent update's metadata" })
  async headUpdateFile(
    @Param('filename') filename: string,
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    const result = await this.deviceAgentService.headUpdateFile({ filename });

    if (result.kind === 'redirect') {
      res.set({ 'Cache-Control': 'no-store' });
      res.redirect(302, result.url);
      return;
    }

    res.set({
      'Content-Type': result.contentType,
      'Cache-Control': 'public, max-age=300',
      ...(result.contentLength
        ? { 'Content-Length': result.contentLength.toString() }
        : {}),
    });

    return '';
  }

  // --- Session-only endpoints (no org check) ---

  @Post('auth-consent')
  @SkipAuditLog()
  @UseGuards(HybridAuthGuard)
  @SkipOrgCheck()
  @ApiOperation({
    summary: 'Confirm a device-agent sign-in',
    description:
      'Record that the signed-in user confirmed a device-agent sign-in. Returns a single-use consent token for POST /v1/device-agent/auth-code.',
  })
  @ApiBody({ type: AuthConsentDto })
  async recordAuthConsent(
    @Req() req: ExpressRequest,
    @Body() dto: AuthConsentDto,
  ) {
    return this.deviceAgentAuthService.recordAuthConsent({
      headers: sessionHeaders(req),
      state: dto.state,
      callbackPort: dto.callback_port,
      codeChallenge: dto.code_challenge,
    });
  }

  @Post('auth-code')
  @SkipAuditLog()
  @UseGuards(HybridAuthGuard)
  @SkipOrgCheck()
  @ApiOperation({
    summary: 'Create a device-agent auth code',
    description:
      'Create a single-use device-agent auth code for a sign-in the user confirmed. Requires a consent token from POST /v1/device-agent/auth-consent.',
  })
  @ApiBody({ type: AuthCodeDto })
  async generateAuthCode(@Req() req: ExpressRequest, @Body() dto: AuthCodeDto) {
    return this.deviceAgentAuthService.generateAuthCode({
      headers: sessionHeaders(req),
      consentToken: dto.consent_token,
    });
  }

  @Get('my-organizations')
  @UseGuards(HybridAuthGuard)
  @SkipOrgCheck()
  @ApiOperation({ summary: 'List organizations for the current device' })
  async getMyOrganizations(
    @Req() req: AuthenticatedRequest,
    @UserId() userId: string,
  ) {
    const result = await this.deviceAgentAuthService.getMyOrganizations({
      userId,
    });
    const boundOrgId = boundOrganizationId(req);
    if (boundOrgId === undefined) return result;
    return {
      organizations: result.organizations.filter(
        (org) => org.organizationId === boundOrgId,
      ),
    };
  }

  @Post('register')
  @SkipAuditLog()
  @UseGuards(HybridAuthGuard)
  @SkipOrgCheck()
  @ApiOperation({ summary: 'Register a device agent' })
  async registerDevice(
    @Req() req: AuthenticatedRequest,
    @UserId() userId: string,
    @Body() dto: RegisterDeviceDto,
  ) {
    const { sessionId } = req;
    if (!sessionId) {
      throw new UnauthorizedException('Session ID missing from request');
    }
    return this.deviceAgentAuthService.registerDevice({ userId, sessionId, dto });
  }

  @Post('check-in')
  @SkipAuditLog()
  @UseGuards(HybridAuthGuard)
  @SkipOrgCheck()
  @ApiOperation({ summary: 'Submit a device check-in' })
  async checkIn(
    @Req() req: AuthenticatedRequest,
    @UserId() userId: string,
    @Body() dto: CheckInDto,
  ) {
    const { sessionId, sessionDeviceAgent } = req;
    if (!sessionId) {
      throw new UnauthorizedException('Session ID missing from request');
    }
    return this.deviceAgentAuthService.checkIn({
      userId,
      sessionId,
      sessionDeviceAgent: sessionDeviceAgent ?? false,
      dto,
    });
  }

  @Get('status')
  @UseGuards(HybridAuthGuard)
  @SkipOrgCheck()
  @ApiOperation({ summary: 'Get device-agent status' })
  async getDeviceStatus(
    @Req() req: AuthenticatedRequest,
    @UserId() userId: string,
    @Query('deviceId') deviceId?: string,
    @Query('organizationId') organizationId?: string,
  ) {
    const boundOrgId = boundOrganizationId(req);
    if (boundOrgId === undefined) {
      return this.deviceAgentAuthService.getDeviceStatus({
        userId,
        deviceId,
        organizationId,
      });
    }
    if (!boundOrgId || (organizationId && organizationId !== boundOrgId)) {
      throw new ForbiddenException(
        'This credential is limited to a different organization',
      );
    }
    const result = await this.deviceAgentAuthService.getDeviceStatus({
      userId,
      deviceId,
      organizationId: boundOrgId,
    });
    const device = 'device' in result ? result.device : undefined;
    if (device && device.organizationId !== boundOrgId) {
      throw new NotFoundException('Device not found');
    }
    return result;
  }

  // --- RBAC-protected endpoints (existing) ---

  @Get('mac')
  @UseGuards(HybridAuthGuard, PermissionGuard)
  @RequirePermission('app', 'read')
  @ApiSecurity('apikey')
  @ApiOperation(DEVICE_AGENT_OPERATIONS.downloadMacAgent)
  @ApiResponse(DOWNLOAD_MAC_AGENT_RESPONSES[200])
  @ApiResponse(DOWNLOAD_MAC_AGENT_RESPONSES[401])
  @ApiResponse(DOWNLOAD_MAC_AGENT_RESPONSES[404])
  @ApiResponse(DOWNLOAD_MAC_AGENT_RESPONSES[500])
  async downloadMacAgent(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    const { stream, filename, contentType } =
      await this.deviceAgentService.downloadMacAgent();

    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    });

    return new StreamableFile(stream);
  }

  @Get('windows')
  @UseGuards(HybridAuthGuard, PermissionGuard)
  @RequirePermission('app', 'read')
  @ApiSecurity('apikey')
  @ApiOperation(DEVICE_AGENT_OPERATIONS.downloadWindowsAgent)
  @ApiResponse(DOWNLOAD_WINDOWS_AGENT_RESPONSES[200])
  @ApiResponse(DOWNLOAD_WINDOWS_AGENT_RESPONSES[401])
  @ApiResponse(DOWNLOAD_WINDOWS_AGENT_RESPONSES[404])
  @ApiResponse(DOWNLOAD_WINDOWS_AGENT_RESPONSES[500])
  async downloadWindowsAgent(
    @OrganizationId() organizationId: string,
    @AuthContext() authContext: AuthContextType,
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    const { stream, filename, contentType } =
      await this.deviceAgentService.downloadWindowsAgent();

    res.set({
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    });

    return new StreamableFile(stream);
  }

  @Delete('sessions/:deviceId')
  @UseGuards(HybridAuthGuard, PermissionGuard)
  @RequirePermission('member', 'update')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Revoke a device agent session' })
  async revokeAgentAccess(
    @OrganizationId() organizationId: string,
    @Param('deviceId') deviceId: string,
  ) {
    await this.deviceAgentAuthService.revokeAgentAccess({
      organizationId,
      deviceId,
    });
  }
}
