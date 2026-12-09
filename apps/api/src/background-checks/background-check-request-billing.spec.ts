jest.mock('@db', () => ({
  BackgroundCheckStatus: { invited: 'invited', failed: 'failed' },
  Prisma: { PrismaClientKnownRequestError: class extends Error {} },
  db: {
    backgroundCheckRequest: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
      deleteMany: jest.fn(),
    },
    member: { findFirst: jest.fn() },
  },
}));

import { HttpException, HttpStatus } from '@nestjs/common';
import { db } from '@db';
import { BackgroundCheckIdentityClient } from './background-check-identity.client';
import { BackgroundCheckPaymentService } from './background-check-payment.service';
import { BackgroundChecksService } from './background-checks.service';

type Row = { id: string; memberId: string; status: string };

function setupStore() {
  let row: Row | null = null;
  let seq = 0;
  const table = db.backgroundCheckRequest as unknown as Record<
    string,
    jest.Mock
  >;
  table.findUnique.mockImplementation(async () => row);
  table.create.mockImplementation(async ({ data }: { data: Row }) => {
    seq += 1;
    row = { ...data, id: `bcr_${seq}` };
    return row;
  });
  table.update.mockImplementation(
    async ({ data }: { data: Partial<Row> }) => {
      if (!row) throw new Error('missing row');
      row = { ...row, ...data };
      return row;
    },
  );
  table.delete.mockImplementation(async () => {
    row = null;
  });
  table.deleteMany.mockImplementation(async () => {
    row = null;
  });
  (db.member.findFirst as jest.Mock).mockResolvedValue({
    id: 'mem_1',
    organizationId: 'org_1',
  });
  return { getRow: () => row };
}

function makeAllowance(included: number) {
  const consumedSources = new Set<string>();
  const charge = jest.fn(
    async ({ requestId }: { requestId: string; memberId: string }) => {
      if (!consumedSources.has(requestId)) {
        if (consumedSources.size >= included) {
          throw new HttpException(
            { code: 'background_check_subscription_exhausted' },
            HttpStatus.PAYMENT_REQUIRED,
          );
        }
        consumedSources.add(requestId);
      }
      return {
        paymentIntentId: null,
        invoiceId: null,
        status: 'subscription_included',
        amount: 0,
        currency: 'usd',
      };
    },
  );
  return { charge, used: () => consumedSources.size };
}

const request = {
  organizationId: 'org_1',
  memberId: 'mem_1',
  employeeName: 'Ada Lovelace',
  employeeEmail: 'ada@example.com',
  requesterEmail: 'admin@example.com',
};

function makeService(charge: jest.Mock) {
  const identityClient = {
    createBackgroundCheck: jest
      .fn()
      .mockResolvedValue({ id: 'chk', status: 'invited', candidateUrl: null }),
  };
  return new BackgroundChecksService(
    identityClient as unknown as BackgroundCheckIdentityClient,
    { charge, refund: jest.fn() } as unknown as BackgroundCheckPaymentService,
  );
}

describe('background check billing per request', () => {
  beforeEach(() => jest.clearAllMocks());

  it('charges again after delete and re-request for the same member', async () => {
    setupStore();
    const allowance = makeAllowance(5);
    const service = makeService(allowance.charge);

    await service.requestForMember(request);
    await service.deleteForMember({ organizationId: 'org_1', memberId: 'mem_1' });
    await service.requestForMember(request);

    expect(allowance.used()).toBe(2);
    expect(allowance.charge).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ requestId: 'bcr_1' }),
    );
    expect(allowance.charge).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ requestId: 'bcr_2' }),
    );
  });

  it('refuses the re-request when the allowance is exhausted and frees the slot', async () => {
    const store = setupStore();
    const allowance = makeAllowance(1);
    const service = makeService(allowance.charge);

    await service.requestForMember(request);
    await service.deleteForMember({ organizationId: 'org_1', memberId: 'mem_1' });

    await expect(service.requestForMember(request)).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(allowance.used()).toBe(1);
    expect(store.getRow()).toBeNull();
  });

  it('does not charge again when the same request is repeated', async () => {
    setupStore();
    const allowance = makeAllowance(5);
    const service = makeService(allowance.charge);

    await service.requestForMember(request);
    await service.requestForMember(request);

    expect(allowance.charge).toHaveBeenCalledTimes(1);
  });
});
