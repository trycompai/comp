import { db } from '@db';
import { getBillingSku, type BillingSkuKey } from '@trycompai/billing';
import { BillingEntitlementsService } from './billing-entitlements.service';
import { changeSubscriptionPlan } from './billing-subscription-plans';

jest.mock('@db', () => ({
  db: {
    organizationBillingSubscription: {
      findUnique: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    billingUsageEvent: { findUnique: jest.fn(), create: jest.fn() },
    $transaction: jest.fn(),
  },
  Prisma: {},
}));

interface Row {
  id: string;
  organizationId: string;
  skuKey: string;
  stripeStatus: string;
  stripeSubscriptionId: string;
  stripeSubscriptionItemId: string;
  stripePriceId: string;
  currentPeriodStart: Date | null;
  currentPeriodEnd: Date | null;
  includedQuantity: number;
  usedQuantity: number;
  cancelAtPeriodEnd: boolean;
  canceledAt: Date | null;
  updatedAt: Date;
}

interface UpdateManyArgs {
  where: { id: string; usedQuantity?: { lt: number } };
  data: Partial<Omit<Row, 'usedQuantity'>> & {
    usedQuantity?: number | { increment: number };
  };
}

interface StripeUpdateParams {
  items: Array<{ id: string; price: string; quantity?: number }>;
  proration_behavior: string;
}

const mockedDb = db as unknown as {
  organizationBillingSubscription: {
    findUnique: jest.Mock;
    update: jest.Mock;
    updateMany: jest.Mock;
  };
  billingUsageEvent: { findUnique: jest.Mock; create: jest.Mock };
  $transaction: jest.Mock;
};

const periodStart = new Date(Date.now() - 24 * 60 * 60 * 1000);
const periodEnd = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000);
const unitAmount = (skuKey: string) =>
  getBillingSku({ skuKey: skuKey as BillingSkuKey }).unitAmount;
const included = (skuKey: BillingSkuKey): number =>
  getBillingSku({ skuKey }).includedUsage?.quantity ?? 0;

/** In-memory subscription row and a Stripe subscription that books a credit
 *  for any prorated price decrease. */
function setup(startSkuKey: BillingSkuKey) {
  const row: Row = {
    id: 'obs_1',
    organizationId: 'org_1',
    skuKey: startSkuKey,
    stripeStatus: 'active',
    stripeSubscriptionId: 'sub_1',
    stripeSubscriptionItemId: 'si_1',
    stripePriceId: `price_${startSkuKey}`,
    currentPeriodStart: periodStart,
    currentPeriodEnd: periodEnd,
    includedQuantity: included(startSkuKey),
    usedQuantity: 0,
    cancelAtPeriodEnd: false,
    canceledAt: null,
    updatedAt: new Date(),
  };
  const stripe = { price: `price_${startSkuKey}`, quantity: 1, credit: 0 };
  const events: Array<{ eventType: string }> = [];
  let tick = 0;

  mockedDb.$transaction.mockImplementation(
    async (fn: (tx: typeof db) => Promise<unknown>) => fn(db),
  );
  mockedDb.organizationBillingSubscription.findUnique.mockImplementation(
    async (args: { where: { organizationId_skuKey: { skuKey: string } } }) =>
      args.where.organizationId_skuKey.skuKey === row.skuKey ? { ...row } : null,
  );
  mockedDb.organizationBillingSubscription.update.mockImplementation(
    async (args: { data: Partial<Row> }) => {
      Object.assign(row, args.data, { updatedAt: new Date(++tick) });
      return { ...row };
    },
  );
  mockedDb.organizationBillingSubscription.updateMany.mockImplementation(
    async ({ where, data }: UpdateManyArgs) => {
      if (where.usedQuantity && row.usedQuantity >= where.usedQuantity.lt) {
        return { count: 0 };
      }
      const { usedQuantity, ...rest } = data;
      Object.assign(row, rest);
      if (typeof usedQuantity === 'number') row.usedQuantity = usedQuantity;
      if (typeof usedQuantity === 'object') {
        row.usedQuantity += usedQuantity.increment;
      }
      return { count: 1 };
    },
  );
  mockedDb.billingUsageEvent.findUnique.mockResolvedValue(null);
  mockedDb.billingUsageEvent.create.mockImplementation(
    async (args: { data: { eventType: string } }) => {
      events.push(args.data);
      return args.data;
    },
  );

  const subscriptionsUpdate = jest.fn(
    async (_id: string, params: StripeUpdateParams) => {
      const [item] = params.items;
      const difference = unitAmount(item.price.slice('price_'.length)) -
        unitAmount(stripe.price.slice('price_'.length));
      if (difference < 0 && params.proration_behavior !== 'none') {
        stripe.credit += -difference;
      }
      stripe.price = item.price;
      if (item.quantity !== undefined) stripe.quantity = item.quantity;
      return {
        id: 'sub_1',
        status: 'active',
        cancel_at_period_end: false,
        canceled_at: null,
        items: { data: [{ id: 'si_1' }] },
      };
    },
  );

  const entitlements = new BillingEntitlementsService();
  jest.spyOn(entitlements, 'writeAuditEvent').mockResolvedValue(undefined);

  const switchTo = async (skuKey: BillingSkuKey) => {
    await changeSubscriptionPlan({
      organizationId: 'org_1',
      subscription: { ...row },
      skuKey,
      stripePriceId: `price_${skuKey}`,
      includedQuantity: included(skuKey),
      stripeService: {
        getClient: () => ({ subscriptions: { update: subscriptionsUpdate } }),
      } as never,
      entitlements,
    });
    // The customer.subscription.updated webhook for the same period.
    await entitlements.syncSubscriptionItem({
      organizationId: 'org_1',
      skuKey,
      stripeSubscriptionId: 'sub_1',
      stripeSubscriptionItemId: 'si_1',
      stripePriceId: `price_${skuKey}`,
      stripeStatus: 'active',
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
      includedQuantity: included(skuKey),
      cancelAtPeriodEnd: false,
      canceledAt: null,
      stripeEventId: `evt_${tick}`,
    });
  };

  const consume = (sourceResourceId: string) =>
    entitlements.tryConsumeIncludedUsage({
      organizationId: 'org_1',
      skuKey: row.skuKey as BillingSkuKey,
      sourceResourceId,
    });

  return { row, stripe, events, switchTo, consume };
}

describe.each([
  ['pentest', 'pentest_monthly_1', 'pentest_monthly_5_current'],
  ['background check', 'background_checks_monthly_3', 'background_checks_monthly_20'],
] as const)('%s plan switching', (_product, lower, higher) => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('upgrade, consume, downgrade leaves no credit and keeps the used quantity', async () => {
    const billing = setup(lower);

    await billing.switchTo(higher);
    expect(billing.row.includedQuantity).toBe(included(higher));
    await expect(billing.consume('run_1')).resolves.toMatchObject({ status: 'consumed' });
    await expect(billing.consume('run_2')).resolves.toMatchObject({ status: 'consumed' });

    await billing.switchTo(lower);

    expect(billing.stripe.credit).toBe(0);
    expect(billing.row.usedQuantity).toBe(2);
    expect(billing.row.includedQuantity).toBe(included(lower));
    expect(billing.events.filter((e) => e.eventType === 'grant')).toHaveLength(0);
  });

  it('adds no units when the plan is switched back and forth', async () => {
    const billing = setup(lower);
    await billing.consume('run_1');

    for (let round = 0; round < 3; round += 1) {
      await billing.switchTo(higher);
      expect(billing.row.includedQuantity).toBe(included(higher));
      await billing.switchTo(lower);
      expect(billing.row.includedQuantity).toBe(included(lower));
    }

    expect(billing.stripe.quantity).toBe(1);
    expect(billing.stripe.credit).toBe(0);
    expect(billing.row.usedQuantity).toBe(1);
    expect(billing.events.filter((e) => e.eventType === 'grant')).toHaveLength(0);
    const remaining = billing.row.includedQuantity - billing.row.usedQuantity;
    expect(remaining).toBe(included(lower) - 1);
  });
});
