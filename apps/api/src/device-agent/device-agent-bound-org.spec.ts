import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthenticatedRequest } from '../auth/types';
import type { DeviceAgentAuthService } from './device-agent-auth.service';
import { DeviceAgentController } from './device-agent.controller';
import type { DeviceAgentService } from './device-agent.service';

jest.mock('@db', () => ({ db: {} }));
jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));
jest.mock('@trycompai/auth', () => ({
  statement: { app: ['create', 'read', 'update', 'delete'] },
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

const organizations = [
  { organizationId: 'org_a', organizationName: 'A', organizationSlug: 'a', role: 'admin' },
  { organizationId: 'org_b', organizationName: 'B', organizationSlug: 'b', role: 'admin' },
];
const devices = [
  { id: 'dev_a', organizationId: 'org_a' },
  { id: 'dev_b', organizationId: 'org_b' },
];

const authService = {
  getMyOrganizations: jest.fn(),
  getDeviceStatus: jest.fn(),
};

const controller = new DeviceAgentController(
  {} as DeviceAgentService,
  authService as unknown as DeviceAgentAuthService,
);

function request(overrides: Partial<AuthenticatedRequest>): AuthenticatedRequest {
  return { organizationId: '', ...overrides } as AuthenticatedRequest;
}

const mcpRequest = request({ organizationId: 'org_a', isMcpOAuth: true });
const sessionRequest = request({ organizationId: '' });

beforeEach(() => {
  jest.clearAllMocks();
  authService.getMyOrganizations.mockResolvedValue({ organizations });
  authService.getDeviceStatus.mockImplementation(
    async ({ deviceId, organizationId }: { deviceId?: string; organizationId?: string }) => {
      if (deviceId) {
        const device = devices.find((d) => d.id === deviceId);
        if (!device) throw new NotFoundException('Device not found');
        return { device };
      }
      return {
        devices: devices.filter((d) => !organizationId || d.organizationId === organizationId),
      };
    },
  );
});

describe('device-agent self-service routes with org-bound credentials', () => {
  it('my-organizations returns only the MCP token bound org', async () => {
    const result = await controller.getMyOrganizations(mcpRequest, 'user_1');
    expect(result.organizations.map((o) => o.organizationId)).toEqual(['org_a']);
  });

  it('my-organizations is unchanged for a session', async () => {
    const result = await controller.getMyOrganizations(sessionRequest, 'user_1');
    expect(result.organizations).toHaveLength(2);
  });

  it('status lists only bound org devices for an MCP token', async () => {
    const result = await controller.getDeviceStatus(mcpRequest, 'user_1');
    expect(result).toEqual({ devices: [devices[0]] });
    expect(authService.getDeviceStatus).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: 'org_a' }),
    );
  });

  it('status rejects another org id for an MCP token', async () => {
    await expect(
      controller.getDeviceStatus(mcpRequest, 'user_1', undefined, 'org_b'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('status hides a device of another org for an MCP token', async () => {
    await expect(
      controller.getDeviceStatus(mcpRequest, 'user_1', 'dev_b'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.getDeviceStatus(mcpRequest, 'user_1', 'dev_a'),
    ).resolves.toEqual({ device: devices[0] });
  });

  it('status rejects an MCP token without an org', async () => {
    await expect(
      controller.getDeviceStatus(request({ isMcpOAuth: true }), 'user_1'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('my-organizations is unchanged for a service token', async () => {
    const serviceRequest = request({ organizationId: 'org_a', isServiceToken: true });
    await expect(controller.getMyOrganizations(serviceRequest, 'user_1')).resolves.toEqual({
      organizations,
    });
  });

  it('status is unchanged for a session', async () => {
    const result = await controller.getDeviceStatus(sessionRequest, 'user_1', undefined, 'org_b');
    expect(result).toEqual({ devices: [devices[1]] });
    await expect(
      controller.getDeviceStatus(sessionRequest, 'user_1', 'dev_b'),
    ).resolves.toEqual({ device: devices[1] });
  });
});
