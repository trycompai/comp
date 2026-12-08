export const ARM_ORIGIN = 'https://management.azure.com';

export const ARM_REQUEST_TIMEOUT_MS = 30_000;
export const ARM_MAX_PAGES = 100;

const SUBSCRIPTION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_ERROR_TEXT = 200;

export function isAzureSubscriptionId(value: unknown): value is string {
  return typeof value === 'string' && SUBSCRIPTION_ID_PATTERN.test(value);
}

export function assertAzureSubscriptionId(value: unknown): string {
  if (!isAzureSubscriptionId(value)) {
    throw new Error(
      'AZURE_SUB_INVALID: Azure Subscription ID must be a GUID. Run the Azure setup to detect it again.',
    );
  }
  return value;
}

/** Whether the URL parses and its scheme and host are the ARM origin. */
export function isArmUrl(url: string): boolean {
  try {
    return new URL(url).origin === ARM_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Builds an ARM URL from a resource id that came from an API response.
 * Returns null unless the id is an absolute ARM resource path and the
 * result stays on the ARM origin.
 */
export function armResourceUrl(params: {
  resourceId: unknown;
  suffix: string;
}): string | null {
  const { resourceId, suffix } = params;
  if (typeof resourceId !== 'string') return null;
  if (
    !resourceId.startsWith('/subscriptions/') &&
    !resourceId.startsWith('/providers/')
  ) {
    return null;
  }
  if (resourceId.includes('//') || /[@\\?#\s]/.test(resourceId)) return null;
  try {
    const url = new URL(`${resourceId}${suffix}`, ARM_ORIGIN);
    if (url.origin !== ARM_ORIGIN) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function truncate(text: string): string {
  return text.length > MAX_ERROR_TEXT
    ? `${text.slice(0, MAX_ERROR_TEXT)}…`
    : text;
}

/**
 * A bounded description of a failed Azure response: the status plus the
 * provider error code and message when the body is Azure's JSON error shape.
 * The raw body is never returned.
 */
export async function describeAzureError(response: Response): Promise<string> {
  let code: string | undefined;
  let message: string | undefined;
  try {
    const body: unknown = JSON.parse(await response.text());
    const record =
      body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const error =
      record.error && typeof record.error === 'object'
        ? (record.error as Record<string, unknown>)
        : record;
    if (typeof error.code === 'string') code = truncate(error.code);
    if (typeof error.message === 'string') message = truncate(error.message);
    if (!message && typeof record.error_description === 'string') {
      message = truncate(record.error_description);
    }
    if (!code && typeof record.error === 'string')
      code = truncate(record.error);
  } catch {
    // Body is not JSON; report the status only.
  }
  const detail = [code, message].filter(Boolean).join(': ');
  return detail ? `${response.status} ${detail}` : `${response.status}`;
}

/** GET (or other method) on an ARM URL with auth and a timeout. */
export function fetchArm(params: {
  accessToken: string;
  url: string;
  method?: string;
}): Promise<Response> {
  if (!isArmUrl(params.url)) {
    return Promise.reject(new Error('Refused a request outside Azure ARM'));
  }
  return fetch(params.url, {
    method: params.method ?? 'GET',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    signal: AbortSignal.timeout(ARM_REQUEST_TIMEOUT_MS),
  });
}
