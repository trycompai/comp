/**
 * IAM action grammar: a service prefix, a colon, then an alphanumeric action
 * name that may use `*` or `?` wildcards (both parts are case-insensitive in
 * AWS). Mirrors the API-side check so that
 * text outside it (quotes, whitespace, `;`, `$(`) can never reach a copy-paste
 * CloudShell script as shell syntax.
 */
const IAM_ACTION_PATTERN = /^[A-Za-z][A-Za-z0-9-]*:[A-Za-z0-9*?]+$/;

/** Keep only syntactically valid IAM actions, deduplicated, in input order. */
export function filterValidIamActions(actions: readonly string[]): string[] {
  return [...new Set(actions.filter((a) => IAM_ACTION_PATTERN.test(a)))];
}
