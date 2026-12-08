import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Binds a remediation to the exact plan the user reviewed.
 *
 * The preview signs the finalised plan (every request that will run) into an
 * approval token and shows the same plan to the user. Execute accepts only
 * that token and runs the plan inside it unchanged — it never regenerates the
 * plan — so the steps that run are the steps acknowledged. The token is
 * stateless (HMAC), so preview and execute may hit different API instances.
 */

/**
 * Long enough for a batch of previews, an approval wait, execution, and
 * manual retries after the user adds permissions.
 */
const APPROVAL_TTL_MS = 4 * 60 * 60 * 1000;

/**
 * The token embeds the plan; with the plan beside it, this stays far below
 * the 256 KB Trigger run metadata limit. A larger plan is not offered.
 */
export const MAX_APPROVAL_TOKEN_LENGTH = 96 * 1024;

interface ApprovalBinding {
  organizationId: string;
  connectionId: string;
  checkResultId: string;
  remediationKey: string;
  /** The cloud account the plan was built for; a connection can change accounts. */
  accountId: string;
}

interface ApprovalPayload<Plan> extends ApprovalBinding {
  v: 1;
  region: string;
  plan: Plan;
  exp: number;
}

function signingKey(): Buffer {
  const secret = process.env.ENCRYPTION_KEY;
  if (!secret) {
    throw new Error('ENCRYPTION_KEY is required to sign remediation plans');
  }
  return createHmac('sha256', secret)
    .update('cloud-security/remediation-plan-approval/v1')
    .digest();
}

function sign(body: string): string {
  return createHmac('sha256', signingKey()).update(body).digest('base64url');
}

/** SHA-256 of the plan, recorded with the action so the audit trail names what ran. */
export function hashApprovedPlan(plan: object): string {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex');
}

export function signPlanApproval<Plan>(
  params: ApprovalBinding & { region: string; plan: Plan },
): string {
  const payload: ApprovalPayload<Plan> = {
    v: 1,
    organizationId: params.organizationId,
    connectionId: params.connectionId,
    checkResultId: params.checkResultId,
    remediationKey: params.remediationKey,
    accountId: params.accountId,
    region: params.region,
    plan: params.plan,
    exp: Date.now() + APPROVAL_TTL_MS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${sign(body)}`;
}

/**
 * Returns the approved plan in `token` when it was signed by this API for the
 * same finding and has not expired. Throws otherwise. `Plan` is the plan type
 * the caller signed for this finding's connection.
 */
export function verifyPlanApproval<Plan>(
  params: ApprovalBinding & { token: string | undefined },
): { plan: Plan; region: string } {
  const [body, signature, extra] = (params.token ?? '').split('.');
  if (!body || !signature || extra !== undefined) {
    throw new Error(
      'An approved fix plan is required. Open the fix preview and review the plan before applying it.',
    );
  }

  const expected = Buffer.from(sign(body));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error('The approved fix plan is invalid.');
  }

  const payload = JSON.parse(
    Buffer.from(body, 'base64url').toString('utf8'),
  ) as ApprovalPayload<Plan>;
  if (
    payload.v !== 1 ||
    payload.organizationId !== params.organizationId ||
    payload.connectionId !== params.connectionId ||
    payload.checkResultId !== params.checkResultId ||
    payload.remediationKey !== params.remediationKey
  ) {
    throw new Error('The approved fix plan belongs to a different finding.');
  }
  if (payload.accountId !== params.accountId) {
    throw new Error(
      'The approved fix plan was built for a different cloud account. Open the fix preview again.',
    );
  }
  if (payload.exp < Date.now()) {
    throw new Error(
      'The approved fix plan has expired. Open the fix preview again to review a fresh plan.',
    );
  }

  return { plan: payload.plan, region: payload.region };
}
