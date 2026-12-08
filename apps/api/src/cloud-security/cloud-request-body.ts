/** Helpers for inspecting the JSON bodies of cloud remediation requests. */

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export interface BodyEntry {
  key: string;
  value: unknown;
  /** Object keys from the root to this entry (array indices are skipped). */
  path: string[];
}

/** Every object entry in `value`, at any depth. */
export function* walkBody(
  value: unknown,
  path: string[] = [],
): Generator<BodyEntry> {
  if (Array.isArray(value)) {
    for (const item of value) yield* walkBody(item, path);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  for (const [key, child] of Object.entries(record)) {
    const childPath = [...path, key];
    yield { key, value: child, path: childPath };
    yield* walkBody(child, childPath);
  }
}

/** Every string in `value` (object values and array items), with its path. */
export function* walkStrings(
  value: unknown,
  path: string[] = [],
): Generator<{ value: string; path: string[] }> {
  if (typeof value === 'string') {
    yield { value, path };
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) yield* walkStrings(item, path);
    return;
  }
  const record = asRecord(value);
  if (!record) return;
  for (const [key, child] of Object.entries(record)) {
    yield* walkStrings(child, [...path, key]);
  }
}

/**
 * Whether `value` is a CIDR wider than /8 (IPv4) or /7 (IPv6), such as
 * 0.0.0.0/0, 0:0:0:0:0:0:0:0/0, or one half of the internet (0.0.0.0/1).
 * Private ranges (10.0.0.0/8, fc00::/7) are not wider than that.
 */
export function isBroadCidr(value: string): boolean {
  const match = value.trim().match(/^([0-9a-f.:]+)\/(\d{1,3})$/i);
  if (!match) return false;
  const prefix = Number(match[2]);
  return match[1].includes(':') ? prefix < 7 : prefix < 8;
}

function ipv4ToNumber(ip: unknown): number | null {
  if (typeof ip !== 'string') return null;
  const parts = ip.trim().split('.');
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p))) {
    return null;
  }
  const bytes = parts.map(Number);
  if (bytes.some((b) => b > 255)) return null;
  return bytes.reduce((total, b) => total * 256 + b, 0);
}

/**
 * Whether a start–end IPv4 range is wider than a /8, starts at 0.0.0.0
 * (Azure's "all Azure services" rule), or cannot be read.
 */
export function isBroadIpRange(start: unknown, end: unknown): boolean {
  const from = ipv4ToNumber(start);
  const to = ipv4ToNumber(end);
  if (from === null || to === null || from === 0 || to < from) return true;
  return to - from + 1 > 2 ** 24;
}

/** A queryParams key that the URL already has, or null. */
export function duplicateQueryParam(step: {
  url: string;
  queryParams?: Record<string, string>;
}): string | null {
  let url: URL;
  try {
    url = new URL(step.url);
  } catch {
    return null;
  }
  return (
    Object.keys(step.queryParams ?? {}).find((key) =>
      url.searchParams.has(key),
    ) ?? null
  );
}

/** "host/path" of a resource URL, lowercase, to compare a DELETE with a create. */
export function resourceKey(url: string): string | null {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Whether `rollback` targets the resource that `fix` changes or creates
 * (`created` is the fix's created resource, as resourceKey(), if any).
 */
export function rollbackTargetsFix(params: {
  rollback: { url: string };
  fix: { url: string };
  created: string | null;
}): boolean {
  const target = resourceKey(params.rollback.url);
  return (
    target !== null &&
    (target === resourceKey(params.fix.url) || target === params.created)
  );
}

/** Read responses by resourceKey() of the read URL: the state a rollback may restore. */
export type ObservedState = ReadonlyMap<string, unknown>;

export function observedState(
  reads: Array<{ url: string; response: unknown }>,
): Map<string, unknown> {
  const observed = new Map<string, unknown>();
  for (const { url, response } of reads) {
    const key = resourceKey(url);
    if (key && response !== null && response !== undefined) {
      observed.set(key, response);
    }
  }
  return observed;
}

/**
 * Whether every value in `body` equals the value at the same path in
 * `observed`: keys and strings compare case-insensitively, arrays by index
 * and length. A null in `body` matches a missing value.
 */
export function isObservedSubset(body: unknown, observed: unknown): boolean {
  if (Array.isArray(body)) {
    return (
      Array.isArray(observed) &&
      observed.length === body.length &&
      body.every((item, i) => isObservedSubset(item, observed[i]))
    );
  }
  const record = asRecord(body);
  if (record) {
    const seen = asRecord(observed);
    if (!seen) return false;
    const keys = new Map(Object.keys(seen).map((k) => [k.toLowerCase(), k]));
    return Object.entries(record).every(([key, value]) => {
      const seenKey = keys.get(key.toLowerCase());
      return isObservedSubset(
        value,
        seenKey === undefined ? undefined : seen[seenKey],
      );
    });
  }
  if (body === null) return observed === null || observed === undefined;
  if (typeof body === 'string' && typeof observed === 'string') {
    return body.toLowerCase() === observed.toLowerCase();
  }
  return body === observed;
}

/**
 * Judges a write that opens access or weakens a control (`loosening`, from
 * the fix-phase checks). A fix step may never; a rollback step may only when
 * its whole body restores what a read step observed on the same resource
 * (`observed`), so a model-written rollback cannot open more than was open.
 */
export function judgeLoosening(params: {
  loosening: string | null;
  phase: 'fix' | 'rollback';
  body: Record<string, unknown> | undefined;
  observed: unknown;
}): string | null {
  const { loosening, phase, body, observed } = params;
  if (!loosening) return null;
  if (phase === 'fix') return loosening;
  if (observed !== undefined && isObservedSubset(body ?? {}, observed)) {
    return null;
  }
  return `${loosening}; a rollback may only restore values a read step observed on this resource`;
}

/**
 * A value that weakens a security setting, as [path suffix, bad values]. The
 * suffix matches the last keys of an entry's path, case-insensitively.
 */
export type WeakeningRule = [suffix: string[], bad: readonly unknown[]];

/** The first rule a body entry breaks, as "may not set a.b to x". */
export function findWeakening(
  body: unknown,
  rules: readonly WeakeningRule[],
): string | null {
  for (const entry of walkBody(body)) {
    const path = entry.path.map((key) => key.toLowerCase());
    for (const [suffix, bad] of rules) {
      const tail = path.slice(-suffix.length);
      const matches =
        tail.length === suffix.length &&
        suffix.every((key, i) => key.toLowerCase() === tail[i]);
      const value =
        typeof entry.value === 'string'
          ? entry.value.toLowerCase()
          : entry.value;
      const isBad = bad.some((candidate) =>
        typeof candidate === 'string'
          ? candidate.toLowerCase() === value
          : candidate === value,
      );
      if (matches && isBad) {
        return `may not set ${suffix.join('.')} to ${JSON.stringify(entry.value)}`;
      }
    }
  }
  return null;
}
