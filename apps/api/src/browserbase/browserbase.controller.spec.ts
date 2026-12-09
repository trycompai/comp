// apps/api/src/browserbase/browserbase.controller.spec.ts
jest.mock('@db', () => ({
  db: {},
  Prisma: {
    PrismaClientKnownRequestError: class PrismaClientKnownRequestError extends Error {
      code: string;
      constructor(message: string, { code }: { code: string }) {
        super(message);
        this.code = code;
      }
    },
  },
  TaskFrequency: {
    daily: 'daily',
    weekly: 'weekly',
    monthly: 'monthly',
    quarterly: 'quarterly',
    yearly: 'yearly',
  },
}));

jest.mock('../auth/auth.server', () => ({
  auth: {
    api: {
      getSession: jest.fn(),
    },
  },
}));

jest.mock('@trycompai/auth', () => ({
  statement: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { Response } from 'express';
import type { AuthContext } from '../auth/types';
import { HybridAuthGuard } from '../auth/hybrid-auth.guard';
import { PermissionGuard, PERMISSIONS_KEY } from '../auth/permission.guard';
import { BrowserbaseController } from './browserbase.controller';
import { BrowserbaseService } from './browserbase.service';

const apiKeyCaller = (scopes: string[]): AuthContext =>
  ({
    organizationId: 'org_1',
    authType: 'api-key',
    isApiKey: true,
    isPlatformAdmin: false,
    apiKeyScopes: scopes,
    userRoles: null,
  }) as AuthContext;
const EVIDENCE_READER = apiKeyCaller(['task:read', 'evidence:read']);
const TASK_READER = apiKeyCaller(['task:read']);

describe('BrowserbaseController.navigateToUrl permission', () => {
  it('requires a write-level integration permission, not read', () => {
    // Moving a live session steers an authenticated browser, so it is a write on
    // the org's integration state — read-level access must not be enough.
    // Read the handler off the descriptor: the permission metadata is attached to
    // the function object, not to the prototype method slot.
    const handler = Object.getOwnPropertyDescriptor(
      BrowserbaseController.prototype,
      'navigateToUrl',
    )?.value as object;
    const required = Reflect.getMetadata(PERMISSIONS_KEY, handler);
    expect(required).toEqual([
      { resource: 'integration', actions: ['update'] },
    ]);
  });
});

describe('BrowserbaseController.redirectToScreenshot', () => {
  let controller: BrowserbaseController;
  let service: jest.Mocked<
    Pick<BrowserbaseService, 'getScreenshotRedirectUrl'>
  >;

  beforeEach(async () => {
    service = {
      getScreenshotRedirectUrl: jest.fn(),
    } as jest.Mocked<Pick<BrowserbaseService, 'getScreenshotRedirectUrl'>>;

    const moduleRef = await Test.createTestingModule({
      controllers: [BrowserbaseController],
      providers: [{ provide: BrowserbaseService, useValue: service }],
    })
      .overrideGuard(HybridAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(PermissionGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = moduleRef.get(BrowserbaseController);
  });

  const makeRes = () => {
    const res: Partial<Response> = { redirect: jest.fn() };
    return res as Response & { redirect: jest.Mock };
  };

  it('302-redirects to the freshly minted presigned URL', async () => {
    service.getScreenshotRedirectUrl.mockResolvedValue(
      'https://s3.example.com/fresh-signed',
    );
    const res = makeRes();

    await controller.redirectToScreenshot('bar_1', 'org_1', EVIDENCE_READER, res);

    expect(service.getScreenshotRedirectUrl).toHaveBeenCalledWith({
      runId: 'bar_1',
      organizationId: 'org_1',
      download: false,
    });
    expect(res.redirect).toHaveBeenCalledWith(
      302,
      'https://s3.example.com/fresh-signed',
    );
  });

  it('passes download=true to the service when the query param is "true"', async () => {
    service.getScreenshotRedirectUrl.mockResolvedValue(
      'https://s3.example.com/fresh-signed-attachment',
    );
    const res = makeRes();

    await controller.redirectToScreenshot(
      'bar_1',
      'org_1',
      EVIDENCE_READER,
      res,
      'true',
    );

    expect(service.getScreenshotRedirectUrl).toHaveBeenCalledWith({
      runId: 'bar_1',
      organizationId: 'org_1',
      download: true,
    });
  });

  it('propagates NotFoundException when the service throws', async () => {
    service.getScreenshotRedirectUrl.mockRejectedValue(
      new NotFoundException('Screenshot not found'),
    );
    const res = makeRes();

    await expect(
      controller.redirectToScreenshot(
        'bar_missing',
        'org_1',
        EVIDENCE_READER,
        res,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(res.redirect).not.toHaveBeenCalled();
  });

  it('refuses callers without evidence:read with 403', async () => {
    const res = makeRes();

    await expect(
      controller.redirectToScreenshot('bar_1', 'org_1', TASK_READER, res),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(service.getScreenshotRedirectUrl).not.toHaveBeenCalled();
    expect(res.redirect).not.toHaveBeenCalled();
  });
});

describe('BrowserbaseController run evidence', () => {
  const run = {
    id: 'bar_1',
    automationId: 'bau_1',
    status: 'completed',
    startedAt: new Date('2026-01-01'),
    completedAt: new Date('2026-01-01'),
    error: 'Timed out',
    screenshotUrl: 'https://s3.example.com/signed',
    focusScreenshotUrl: 'https://s3.example.com/focus',
    evaluationStatus: 'pass',
    evaluationReason: 'MFA is on',
    finalUrl: 'https://vendor.example.com/settings',
    logs: [{ event: 'click' }],
    stepRuns: [
      {
        id: 'basr_1',
        status: 'completed',
        screenshotUrl: 'https://s3.example.com/step',
        focusScreenshotUrl: null,
        evaluationStatus: 'pass',
        evaluationReason: 'ok',
      },
    ],
  };
  const service = {
    getRunWithPresignedUrl: jest.fn().mockResolvedValue(run),
    getAutomationRuns: jest.fn().mockResolvedValue([run]),
    getAutomationsWithPresignedUrls: jest
      .fn()
      .mockResolvedValue([{ id: 'bau_1', name: 'MFA', runs: [run] }]),
  };
  const controller = new BrowserbaseController(
    service as unknown as BrowserbaseService,
  );
  const hidden = {
    screenshotUrl: null,
    focusScreenshotUrl: null,
    evaluationStatus: null,
    evaluationReason: null,
    finalUrl: null,
    logs: null,
  };
  const metadata = {
    id: 'bar_1',
    status: 'completed',
    startedAt: run.startedAt,
    error: 'Timed out',
  };

  it('gives task:read-only callers run metadata without evidence', async () => {
    const result = await controller.getRunById('bar_1', 'org_1', TASK_READER);

    expect(result).toMatchObject({ ...metadata, ...hidden });
    expect(result).toMatchObject({
      stepRuns: [
        { id: 'basr_1', screenshotUrl: null, evaluationReason: null },
      ],
    });
  });

  it('gives evidence:read callers the full run', async () => {
    const result = await controller.getRunById(
      'bar_1',
      'org_1',
      EVIDENCE_READER,
    );
    expect(result).toEqual(run);
  });

  it('applies the same rule to run history and the task automation list', async () => {
    const runs = await controller.getAutomationRuns('bau_1', 'org_1', TASK_READER);
    expect(runs[0]).toMatchObject({ ...metadata, ...hidden });

    const automations = await controller.getAutomationsForTask(
      'tsk_1',
      'org_1',
      TASK_READER,
    );
    expect(automations[0]).toMatchObject({
      id: 'bau_1',
      runs: [{ ...metadata, ...hidden }],
    });

    const full = await controller.getAutomationRuns(
      'bau_1',
      'org_1',
      EVIDENCE_READER,
    );
    expect(full[0]).toEqual(run);
  });
});
