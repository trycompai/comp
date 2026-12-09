import type { CloudApiStep } from './cloud-remediation-plan';
import {
  ARM_HOST,
  ARM_ID_SUBSCRIPTION,
  COMPAI_ONLY_WRITES,
  FIX_OPERATIONS,
  FORBIDDEN_KEYS,
  OPEN_SOURCES,
  ROLLBACK_DELETES,
  SENSITIVE_READ,
  WEAKENING,
} from './azure-command-allowlist';
import {
  asRecord,
  duplicateQueryParam,
  findWeakening,
  isBroadCidr,
  isBroadIpRange,
  judgeLoosening,
  type ObservedState,
  resourceKey,
  walkBody,
  walkStrings,
} from './cloud-request-body';
import { ARM_ORIGIN } from './providers/azure/azure-arm-url';
import type { StepPhase } from './cloud-remediation-plan';

/**
 * Which Azure Resource Manager requests an AI-generated remediation plan may
 * send, and with which bodies. Enforced before every request (preview reads,
 * fix steps, automatic and manual rollback) and when a plan is built, so a
 * plan shaped by text planted in a finding cannot reach arbitrary Azure APIs
 * with the customer's token.
 *
 * This is an allowlist: a request that is not listed for its phase is refused.
 */

export interface AzureScope {
  /** The connection's subscription IDs, lowercase. */
  subscriptionIds: ReadonlySet<string>;
}

export interface ArmTarget {
  subscriptionId: string;
  /** Lowercase resource type, e.g. "microsoft.sql/servers/firewallrules". */
  type: string;
  /** Name of the last resource in the path, when the path names one. */
  name?: string;
  /** True when the path ends on a collection or action rather than a resource. */
  collection: boolean;
}

/** Parses an ARM URL path into its subscription and resource type. */
export function armTarget(pathname: string): ArmTarget | null {
  const segments = pathname.split('/').filter(Boolean);
  if (segments[0]?.toLowerCase() !== 'subscriptions' || !segments[1]) {
    return null;
  }
  const subscriptionId = segments[1].toLowerCase();
  let rest = segments.slice(2);
  if (rest[0]?.toLowerCase() === 'resourcegroups') {
    if (rest.length <= 2) {
      return {
        subscriptionId,
        type: 'resourcegroups',
        name: rest[1],
        collection: rest.length < 2,
      };
    }
    rest = rest.slice(2);
  }
  const providerIndex = rest
    .map((s) => s.toLowerCase())
    .lastIndexOf('providers');
  if (providerIndex < 0 || !rest[providerIndex + 1]) {
    return {
      subscriptionId,
      type: 'subscriptions',
      collection: rest.length > 0,
    };
  }
  const namespace = rest[providerIndex + 1];
  const tail = rest.slice(providerIndex + 2);
  const types = tail.filter((_, i) => i % 2 === 0);
  const names = tail.filter((_, i) => i % 2 === 1);
  return {
    subscriptionId,
    type: [namespace, ...types].join('/').toLowerCase(),
    name: names.at(-1),
    collection: tail.length % 2 === 1,
  };
}

/**
 * The resource a fix step may create (as resourceKey()), or null: a PUT of a
 * type that a rollback may delete. Whether it really creates the resource is
 * checked when it runs (azure-command-executor.ts).
 */
export function azureCreatedResource(step: CloudApiStep): string | null {
  if (step.method !== 'PUT') return null;
  try {
    const target = armTarget(new URL(step.url).pathname);
    if (!target || target.collection || !ROLLBACK_DELETES.has(target.type)) {
      return null;
    }
  } catch {
    return null;
  }
  return resourceKey(step.url);
}

/**
 * Returns why a step may not run in `phase`, or null when it may. `scope` is
 * the connection's subscriptions: requests to, or references to, any other
 * subscription are refused. `created` is the resources the fix created (or,
 * in a preview, may create): a rollback may only delete those. `observed` is
 * what the read steps saw: a rollback may only reopen access or turn a
 * control back off by restoring it on the same resource.
 */
export function checkAzureStepPolicy({
  step,
  phase,
  scope,
  created,
  observed,
}: {
  step: CloudApiStep;
  phase: StepPhase;
  scope: AzureScope;
  created?: ReadonlySet<string>;
  observed?: ObservedState;
}): string | null {
  let url: URL;
  try {
    url = new URL(step.url);
  } catch {
    return 'URL must be a valid absolute URL';
  }
  if (url.origin !== ARM_ORIGIN || url.username || url.password) {
    return `only https://${ARM_HOST} requests are allowed`;
  }
  const duplicate = duplicateQueryParam(step);
  if (duplicate) {
    return `queryParams repeats the URL query parameter "${duplicate}"`;
  }
  const target = armTarget(url.pathname);
  if (!target) return 'requests must target a subscription';
  if (!scope.subscriptionIds.has(target.subscriptionId)) {
    return `targets subscription ${target.subscriptionId}, which is not a connected Azure subscription`;
  }

  // Read-only requests may appear in any phase: they change nothing.
  if (step.method === 'GET') {
    return SENSITIVE_READ.test(url.pathname)
      ? 'reads secrets or data, not configuration'
      : null;
  }
  if (phase === 'read') return `${step.method} is not a read-only request`;

  const name = target.name ?? '';
  if (step.method === 'DELETE') {
    if (phase !== 'rollback')
      return 'deletes are only allowed in rollback steps';
    const key = resourceKey(step.url);
    if (
      target.collection ||
      !ROLLBACK_DELETES.has(target.type) ||
      !/^compai[-_]/i.test(name) ||
      !key ||
      !created?.has(key)
    ) {
      return 'rollback may only delete resources the fix created (named compai-*)';
    }
    return null;
  }

  const methods = FIX_OPERATIONS[target.type];
  if (target.collection || !methods?.includes(step.method)) {
    return `${step.method} ${target.type} is not an allowed ${phase} request`;
  }
  if (COMPAI_ONLY_WRITES.has(target.type) && !/^compai[-_]/i.test(name)) {
    return `may only create ${target.type} named compai-*`;
  }

  return checkBody({ step, phase, scope, observed });
}

function checkBody({
  step,
  phase,
  scope,
  observed,
}: {
  step: CloudApiStep;
  phase: 'fix' | 'rollback';
  scope: AzureScope;
  observed?: ObservedState;
}): string | null {
  // An ARM PUT replaces the resource and a PATCH sets the fields it sends, so
  // either one without a body cannot carry the fix.
  if (
    (step.method === 'PUT' || step.method === 'PATCH') &&
    Object.keys(step.body ?? {}).length === 0
  ) {
    return `${step.method} must send the resource in body; the request would be sent empty`;
  }

  const payload = { body: step.body ?? {}, query: step.queryParams ?? {} };

  for (const entry of walkBody(payload)) {
    if (FORBIDDEN_KEYS.has(entry.key.toLowerCase())) {
      return `may not change ${entry.key}; a security fix does not need to`;
    }
  }

  for (const { value } of walkStrings(payload)) {
    for (const match of value.matchAll(ARM_ID_SUBSCRIPTION)) {
      if (!scope.subscriptionIds.has(match[1].toLowerCase())) {
        return `references subscription ${match[1]}, which is not a connected Azure subscription`;
      }
    }
  }

  return judgeLoosening({
    loosening: findLoosening(step.body),
    phase,
    body: step.body,
    observed: observed?.get(resourceKey(step.url) ?? ''),
  });
}

/** Why a body opens access or weakens a control, or null. */
function findLoosening(body: Record<string, unknown> | undefined) {
  // Only the fields that say who may connect in open access: a deny rule or
  // an outbound rule opens nothing, and a destination such as `*` in a rule
  // whose source the fix narrowed is not an opening.
  if (!isDenyRule(body) && !isOutboundRule(body)) {
    for (const { value, path } of walkStrings(body ?? {})) {
      const keys = path.map((k) => k.toLowerCase());
      const key = keys.at(-1) ?? '';
      const isNsgSource = NSG_SOURCE_KEYS.has(key);
      const isIpRule =
        IP_RULE_KEYS.has(key) || (key === 'value' && keys.includes('iprules'));
      if (!isNsgSource && !isIpRule) continue;
      for (const part of value.split(',')) {
        const source = part.trim().toLowerCase();
        if (
          isBroadCidr(source) ||
          (isNsgSource && OPEN_SOURCES.has(source)) ||
          (isIpRule && source === '0.0.0.0')
        ) {
          return `opens access to a large part of the internet (${value})`;
        }
      }
    }
  }
  // `properties` comes from the model and may not be an object.
  const props = asRecord(body?.properties);
  if (
    props &&
    ('startIpAddress' in props || 'endIpAddress' in props) &&
    isBroadIpRange(props.startIpAddress, props.endIpAddress)
  ) {
    return 'opens the firewall to all Azure services or a large part of the internet';
  }

  return findWeakening(body ?? {}, WEAKENING);
}

const NSG_SOURCE_KEYS = new Set([
  'sourceaddressprefix',
  'sourceaddressprefixes',
]);

/** IP allowlist fields: Cosmos DB ipRules/ipRangeFilter, App Service access restrictions. */
const IP_RULE_KEYS = new Set(['ipaddressorrange', 'iprangefilter', 'ipaddress']);

function isOutboundRule(body: Record<string, unknown> | undefined): boolean {
  const direction = asRecord(body?.properties)?.direction;
  return (
    typeof direction === 'string' && direction.toLowerCase() === 'outbound'
  );
}

function isDenyRule(body: Record<string, unknown> | undefined): boolean {
  const access = (body?.properties as { access?: unknown } | undefined)?.access;
  return typeof access === 'string' && access.toLowerCase() === 'deny';
}
