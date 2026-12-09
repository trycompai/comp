import { BadRequestException, NotFoundException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { db } from '@db';
import type { AuthContext } from '../auth/types';
import { AddPolicyControlsDto } from './dto/policy-controls.dto';
import { PoliciesController } from './policies.controller';

jest.mock('../auth/auth.server', () => ({ auth: { api: { getSession: jest.fn() } } }));
jest.mock('@trycompai/auth', () => ({ statement: {}, BUILT_IN_ROLE_PERMISSIONS: {} }));
jest.mock('@trigger.dev/sdk', () => ({ auth: {}, tasks: {} }));
jest.mock('@ai-sdk/openai', () => ({ openai: jest.fn() }));
jest.mock('ai', () => ({ streamText: jest.fn(), convertToModelMessages: jest.fn() }));
jest.mock('@db', () => ({
  db: {
    policy: { findFirst: jest.fn(), update: jest.fn() },
    control: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
    frameworkControlPolicyLink: { deleteMany: jest.fn() },
    $transaction: jest.fn(),
  },
  Frequency: {},
  PolicyStatus: {},
  BackgroundCheckStatus: { completed: 'completed', completed_with_flags: 'completed_with_flags' },
  FindingType: {},
  FindingStatus: {},
  PhaseCompletionType: {},
  TimelinePhaseStatus: {},
  TimelineStatus: {},
}));

const mockDb = db as unknown as {
  policy: { findFirst: jest.Mock; update: jest.Mock };
  control: { findMany: jest.Mock; findFirst: jest.Mock; update: jest.Mock };
  $transaction: jest.Mock;
};

const ORG = 'org_mine';
const auth = { authType: 'session' } as AuthContext;
const controller = Object.create(
  PoliciesController.prototype,
) as PoliciesController;

beforeEach(() => jest.clearAllMocks());

describe('AddPolicyControlsDto', () => {
  it('rejects a non-array body', async () => {
    const dto = plainToInstance(AddPolicyControlsDto, { controlIds: 'ctl_1' });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('rejects non-string items', async () => {
    const dto = plainToInstance(AddPolicyControlsDto, { controlIds: [{ id: 'x' }] });
    expect(await validate(dto)).not.toHaveLength(0);
  });

  it('accepts an array of ids', async () => {
    const dto = plainToInstance(AddPolicyControlsDto, { controlIds: ['ctl_1'] });
    expect(await validate(dto)).toHaveLength(0);
  });
});

describe('addPolicyControls', () => {
  it('rejects a control of another org without writing a link', async () => {
    mockDb.control.findMany.mockResolvedValue([]);
    await expect(
      controller.addPolicyControls('pol_1', { controlIds: ['ctl_foreign'] }, ORG, auth),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(mockDb.control.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['ctl_foreign'] }, organizationId: ORG, archivedAt: null },
      select: { id: true },
    });
    expect(mockDb.policy.update).not.toHaveBeenCalled();
  });

  it('links own-org controls', async () => {
    mockDb.control.findMany.mockResolvedValue([{ id: 'ctl_1' }]);
    await controller.addPolicyControls('pol_1', { controlIds: ['ctl_1', 'ctl_1'] }, ORG, auth);
    expect(mockDb.policy.update).toHaveBeenCalledWith({
      where: { id: 'pol_1', organizationId: ORG },
      data: { controls: { connect: [{ id: 'ctl_1' }] } },
    });
  });
});

describe('getPolicyControls', () => {
  it('limits mapped controls to the caller org', async () => {
    mockDb.policy.findFirst.mockResolvedValue(null);
    mockDb.control.findMany.mockResolvedValue([]);
    await controller.getPolicyControls('pol_1', ORG, auth);
    const arg = mockDb.policy.findFirst.mock.calls[0][0];
    expect(arg.select.controls.where).toEqual({ archivedAt: null, organizationId: ORG });
  });
});

describe('removePolicyControl', () => {
  it('unlinks a foreign policy from an own control', async () => {
    mockDb.policy.findFirst.mockResolvedValue(null);
    mockDb.control.findFirst.mockResolvedValue({ id: 'ctl_1' });
    await controller.removePolicyControl('pol_foreign', 'ctl_1', ORG, auth);
    expect(mockDb.control.update).toHaveBeenCalledWith({
      where: { id: 'ctl_1', organizationId: ORG },
      data: { policies: { disconnect: { id: 'pol_foreign' } } },
    });
    expect(mockDb.$transaction).not.toHaveBeenCalled();
  });

  it('404s when neither the policy nor the control is own', async () => {
    mockDb.policy.findFirst.mockResolvedValue(null);
    mockDb.control.findFirst.mockResolvedValue(null);
    await expect(
      controller.removePolicyControl('pol_foreign', 'ctl_foreign', ORG, auth),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(mockDb.control.update).not.toHaveBeenCalled();
  });

  it('keeps the own-policy path', async () => {
    mockDb.policy.findFirst.mockResolvedValue({ id: 'pol_1' });
    mockDb.$transaction.mockResolvedValue(undefined);
    await controller.removePolicyControl('pol_1', 'ctl_1', ORG, auth);
    expect(mockDb.$transaction).toHaveBeenCalled();
    expect(mockDb.control.update).not.toHaveBeenCalled();
  });
});
