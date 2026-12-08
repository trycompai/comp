import { Test, TestingModule } from '@nestjs/testing';
import { PeopleService } from './people.service';
import { FleetService } from '../lib/fleet.service';
import { TimelinesService } from '../timelines/timelines.service';

jest.mock('@db', () => ({
  Prisma: {},
  BackgroundCheckStatus: {
    completed: 'completed',
    completed_with_flags: 'completed_with_flags',
  },
  db: {
    member: { findFirst: jest.fn(), update: jest.fn(), count: jest.fn() },
    session: { deleteMany: jest.fn() },
  },
}));

jest.mock('@trycompai/auth', () => ({ BUILT_IN_ROLE_PERMISSIONS: {} }));
jest.mock('@trycompai/email', () => ({}));
jest.mock('../frameworks/frameworks-timeline.helper', () => ({
  checkAutoCompletePhases: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./utils/member-validator');
jest.mock('./utils/member-queries');
jest.mock('./utils/login-email-change');
jest.mock('./utils/cancel-removed-member-invitations');
jest.mock('./utils/member-deactivation', () => ({
  collectAssignedItems: jest.fn().mockResolvedValue([]),
  clearAssignments: jest.fn().mockResolvedValue(undefined),
  removeMemberFromOrgChart: jest.fn().mockResolvedValue(undefined),
  notifyOwnerOfUnassignedItems: jest.fn().mockResolvedValue(undefined),
}));

import { db } from '@db';

const mockDb = db as unknown as {
  member: { findFirst: jest.Mock; update: jest.Mock; count: jest.Mock };
  session: { deleteMany: jest.Mock };
};

describe('PeopleService.deleteById session revocation', () => {
  let service: PeopleService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PeopleService,
        { provide: FleetService, useValue: { removeHostsByLabel: jest.fn() } },
        { provide: TimelinesService, useValue: {} },
      ],
    }).compile();
    service = module.get(PeopleService);

    jest.clearAllMocks();
    mockDb.member.findFirst.mockResolvedValue({
      id: 'mem_1',
      userId: 'usr_victim',
      organizationId: 'org_a',
      role: 'employee',
      offboardDate: null,
      fleetDmLabelId: null,
      user: {
        id: 'usr_victim',
        name: 'Victim',
        email: 'victim@example.com',
        role: 'user',
      },
    });
    mockDb.member.update.mockResolvedValue({});
    mockDb.session.deleteMany.mockResolvedValue({ count: 0 });
  });

  it('keeps sessions of other organizations when the user is active elsewhere', async () => {
    mockDb.member.count.mockResolvedValue(1);

    await service.deleteById('mem_1', 'org_a', 'usr_actor', {
      skipOffboarding: true,
    });

    expect(mockDb.session.deleteMany).not.toHaveBeenCalledWith({
      where: { userId: 'usr_victim' },
    });
    expect(mockDb.session.deleteMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        userId: 'usr_victim',
        activeOrganizationId: 'org_a',
      }),
    });
  });

  it('ends every session when the user has no other active membership', async () => {
    mockDb.member.count.mockResolvedValue(0);

    await service.deleteById('mem_1', 'org_a', 'usr_actor', {
      skipOffboarding: true,
    });

    expect(mockDb.session.deleteMany).toHaveBeenCalledWith({
      where: { userId: 'usr_victim' },
    });
  });
});
