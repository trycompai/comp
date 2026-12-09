import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';

jest.mock('@trycompai/auth', () => ({ BUILT_IN_ROLE_PERMISSIONS: {} }));
jest.mock('../auth/service-token.config', () => ({
  resolveServiceByName: jest.fn(),
}));

const findAttachment = jest.fn();
const findComment = jest.fn();
const findTask = jest.fn();
const findVendor = jest.fn();
const findRisk = jest.fn();

jest.mock('@db', () => ({
  db: {
    attachment: { findFirst: (...a: unknown[]) => findAttachment(...a) },
    comment: { findFirst: (...a: unknown[]) => findComment(...a) },
    task: { findFirst: (...a: unknown[]) => findTask(...a) },
    vendor: { findFirst: (...a: unknown[]) => findVendor(...a) },
    risk: { findFirst: (...a: unknown[]) => findRisk(...a) },
    organizationRole: { findMany: jest.fn().mockResolvedValue([]) },
  },
}));

import type { AuthContext } from '../auth/types';
import {
  assertCanReadAttachment,
  assertCanUploadAttachment,
} from './attachment-access';

const key = (...scopes: string[]) =>
  ({
    organizationId: 'org_1',
    isApiKey: true,
    apiKeyScopes: scopes,
    userRoles: null,
  }) as unknown as AuthContext;

const HR_TYPES = [
  'background_check',
  'employment_onboard',
  'employment_offboard',
  'offboarding_checklist',
] as const;

describe('assertCanUploadAttachment', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    findTask.mockResolvedValue({ id: 'tsk_1' });
    findVendor.mockResolvedValue({ id: 'vnd_1' });
    findRisk.mockResolvedValue({ id: 'rsk_1' });
  });

  it.each([
    ...HR_TYPES,
    'vendor',
    'comment',
    'task_item',
    'trust_nda',
    'risk',
  ] as const)('refuses evidence:create alone for %s', async (entityType) => {
    await expect(
      assertCanUploadAttachment({
        authContext: key('evidence:create'),
        entityType,
        entityId: 'x',
      }),
    ).rejects.toBeInstanceOf(
      ['vendor', 'risk'].includes(entityType)
        ? ForbiddenException
        : BadRequestException,
    );
  });

  it('allows a task upload with evidence:create', async () => {
    await expect(
      assertCanUploadAttachment({
        authContext: key('evidence:create'),
        entityType: 'task',
        entityId: 'tsk_1',
      }),
    ).resolves.toBeUndefined();
    expect(findTask).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'tsk_1', organizationId: 'org_1' } }),
    );
  });

  it('allows a vendor upload with vendor:update', async () => {
    await expect(
      assertCanUploadAttachment({
        authContext: key('vendor:update'),
        entityType: 'vendor',
        entityId: 'vnd_1',
      }),
    ).resolves.toBeUndefined();
  });

  it('refuses a task that is not in the organization', async () => {
    findTask.mockResolvedValue(null);
    await expect(
      assertCanUploadAttachment({
        authContext: key('evidence:create'),
        entityType: 'task',
        entityId: 'tsk_missing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('assertCanReadAttachment', () => {
  beforeEach(() => jest.clearAllMocks());

  const read = (authContext: AuthContext) =>
    assertCanReadAttachment({ authContext, attachmentId: 'att_1' });

  it.each(HR_TYPES)(
    'refuses evidence:read without member:read for %s',
    async (entityType) => {
      findAttachment.mockResolvedValue({ entityType, entityId: 'mem_1' });
      await expect(read(key('evidence:read'))).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(read(key('member:read'))).resolves.toBeUndefined();
    },
  );

  it('refuses vendor documents without vendor:read', async () => {
    findAttachment.mockResolvedValue({ entityType: 'vendor', entityId: 'v' });
    await expect(read(key('evidence:read'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(read(key('vendor:read'))).resolves.toBeUndefined();
  });

  it('gates task evidence on evidence:read', async () => {
    findAttachment.mockResolvedValue({ entityType: 'task', entityId: 't' });
    await expect(read(key('task:read'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(read(key('evidence:read'))).resolves.toBeUndefined();
  });

  it('gates comment attachments on the commented entity', async () => {
    findAttachment.mockResolvedValue({ entityType: 'comment', entityId: 'c' });
    findComment.mockResolvedValue({ entityType: 'risk' });
    await expect(read(key('evidence:read'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(read(key('risk:read'))).resolves.toBeUndefined();
  });

  it('needs app:read too for policy comment attachments', async () => {
    findAttachment.mockResolvedValue({ entityType: 'comment', entityId: 'c' });
    findComment.mockResolvedValue({ entityType: 'policy' });
    await expect(read(key('policy:read'))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(read(key('policy:read', 'app:read'))).resolves.toBeUndefined();
  });

  it('answers not-found for an unknown attachment', async () => {
    findAttachment.mockResolvedValue(null);
    await expect(read(key('evidence:read'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});
