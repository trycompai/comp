jest.mock('@db', () => ({
  AuditLogEntityType: new Proxy({}, { get: (_target, key) => key }),
  CommentEntityType: new Proxy({}, { get: (_target, key) => key }),
  db: {
    organization: { findFirst: jest.fn() },
    auditLog: { create: jest.fn() },
    platformAuditLog: { create: jest.fn() },
  },
}));

import { CallHandler, ExecutionContext, Logger } from '@nestjs/common';
import { db } from '@db';
import { lastValueFrom, of, throwError } from 'rxjs';
import { PlatformAuditLogInterceptor } from './platform-audit-log.interceptor';

const mockDb = db as unknown as Record<string, Record<string, jest.Mock>>;

function buildContext(request: Record<string, unknown>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('PlatformAuditLogInterceptor', () => {
  let interceptor: PlatformAuditLogInterceptor;
  const request = {
    method: 'POST',
    url: '/v1/admin/integrations/credentials',
    userId: 'usr_admin',
    params: {},
    body: { providerSlug: 'github' },
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockDb.organization.findFirst.mockResolvedValue({ id: 'org_customer_b' });
    mockDb.platformAuditLog.create.mockResolvedValue({});
    interceptor = new PlatformAuditLogInterceptor();
  });

  it('writes to the platform audit log, not to the admin newest membership', async () => {
    const next: CallHandler = { handle: () => of({ ok: true }) };
    await lastValueFrom(interceptor.intercept(buildContext(request), next));
    await flush();

    expect(mockDb.auditLog.create).not.toHaveBeenCalled();
    expect(mockDb.platformAuditLog.create).toHaveBeenCalledTimes(1);
    const [arg] = mockDb.platformAuditLog.create.mock.calls[0];
    expect(arg.data).not.toHaveProperty('organizationId');
    expect(arg.data.userId).toBe('usr_admin');
    expect(arg.data.entityId).toBe('github');
  });

  it('saves the entry when the admin has no membership', async () => {
    mockDb.organization.findFirst.mockResolvedValue(null);
    const next: CallHandler = { handle: () => of({ ok: true }) };
    await lastValueFrom(interceptor.intercept(buildContext(request), next));
    await flush();

    expect(mockDb.platformAuditLog.create).toHaveBeenCalledTimes(1);
  });

  it('records failed mutations', async () => {
    const next: CallHandler = {
      handle: () => throwError(() => new Error('boom')),
    };
    await expect(
      lastValueFrom(interceptor.intercept(buildContext(request), next)),
    ).rejects.toThrow('boom');
    await flush();

    const [arg] = mockDb.platformAuditLog.create.mock.calls[0];
    expect(arg.data.data.failed).toBe(true);
  });

  it('logs an error when the entry cannot be saved', async () => {
    const errorSpy = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    mockDb.platformAuditLog.create.mockRejectedValue(new Error('db down'));
    const next: CallHandler = { handle: () => of({ ok: true }) };
    await lastValueFrom(interceptor.intercept(buildContext(request), next));
    await flush();

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
