import {
  signPlanApproval,
  verifyPlanApproval,
} from './remediation-plan-approval';
import type { ApprovedCloudPlan } from './cloud-remediation-plan';

const PLAN: ApprovedCloudPlan = {
  description: 'Block public blob access',
  risk: 'low',
  rollbackSupported: false,
  readSteps: [],
  fixSteps: [
    {
      method: 'PATCH',
      url: 'https://management.azure.com/subscriptions/sub-1/resourceGroups/rg/providers/Microsoft.Storage/storageAccounts/acme?api-version=2023-05-01',
      body: { properties: { allowBlobPublicAccess: false } },
      purpose: 'Block public blob access',
    },
  ],
  rollbackSteps: [],
};
const BINDING = {
  organizationId: 'org_1',
  connectionId: 'conn_1',
  checkResultId: 'icr_1',
  remediationKey: 'azure-storage-public',
  accountId: 'sub-1',
};

beforeAll(() => {
  process.env.ENCRYPTION_KEY = 'test-encryption-key';
});

describe('plan approval tokens', () => {
  it('returns the exact signed plan for the same finding', () => {
    const token = signPlanApproval({ ...BINDING, region: 'global', plan: PLAN });
    expect(verifyPlanApproval<ApprovedCloudPlan>({ ...BINDING, token })).toEqual(
      { plan: PLAN, region: 'global' },
    );
  });

  it('rejects a token when the connection now covers other subscriptions', () => {
    const token = signPlanApproval({ ...BINDING, region: 'global', plan: PLAN });
    expect(() =>
      verifyPlanApproval({ ...BINDING, accountId: 'sub-2', token }),
    ).toThrow(/different cloud account/);
  });

  it('refuses a missing token', () => {
    expect(() => verifyPlanApproval({ ...BINDING, token: undefined })).toThrow(
      /approved fix plan is required/,
    );
  });

  it('refuses a plan changed after signing', () => {
    const [body, signature] = signPlanApproval({
      ...BINDING,
      region: 'global',
      plan: PLAN,
    }).split('.');
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    payload.plan.fixSteps[0].body = {
      properties: { allowBlobPublicAccess: true },
    };
    const tampered = `${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${signature}`;
    expect(() => verifyPlanApproval({ ...BINDING, token: tampered })).toThrow(
      /invalid/,
    );
  });

  it('refuses a token for another finding or organization', () => {
    const token = signPlanApproval({ ...BINDING, region: 'global', plan: PLAN });
    expect(() =>
      verifyPlanApproval({ ...BINDING, checkResultId: 'icr_2', token }),
    ).toThrow(/different finding/);
    expect(() =>
      verifyPlanApproval({ ...BINDING, organizationId: 'org_2', token }),
    ).toThrow(/different finding/);
  });

  it('refuses an expired approval', () => {
    jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') });
    const token = signPlanApproval({ ...BINDING, region: 'global', plan: PLAN });
    jest.setSystemTime(new Date('2026-01-01T04:00:01Z'));
    expect(() => verifyPlanApproval({ ...BINDING, token })).toThrow(/expired/);
    jest.useRealTimers();
  });
});
