/**
 * IAM action grammar: a service prefix, a colon, then an alphanumeric action
 * name that may use `*` or `?` wildcards (e.g. `s3:GetObject`, `ec2:Describe*`).
 * AWS treats both parts as case-insensitive, so both cases are accepted.
 *
 * Permission lists are assembled from model output, and model output can echo
 * attacker-controlled finding text. Anything outside this grammar (quotes,
 * whitespace, `;`, backticks, `$(`) is dropped so it can never reach the
 * copy-paste CloudShell script as shell syntax.
 */
const IAM_ACTION_PATTERN = /^[A-Za-z][A-Za-z0-9-]*:[A-Za-z0-9*?]+$/;

export const REMEDIATION_ROLE_NAME = 'CompAI-Remediator';

/** Keep only syntactically valid IAM actions, deduplicated, in input order. */
export function filterValidIamActions(actions: readonly string[]): string[] {
  return [...new Set(actions.filter((a) => IAM_ACTION_PATTERN.test(a)))];
}

/** Wrap a value in single quotes so the shell treats it as one literal word. */
function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Build the `aws iam put-role-policy` command the customer copies into
 * CloudShell. Always includes ALL provided (valid) permissions — no IAM reads,
 * no merging — which avoids eventual consistency issues.
 */
export function buildPermissionScript(actions: readonly string[]): string {
  const valid = filterValidIamActions(actions).sort();
  if (valid.length === 0) {
    return `# Could not determine the missing IAM action. Add the required permission manually to the ${REMEDIATION_ROLE_NAME} role.`;
  }
  const policy = JSON.stringify({
    Version: '2012-10-17',
    Statement: [{ Effect: 'Allow', Action: valid, Resource: '*' }],
  });
  return [
    'aws iam put-role-policy',
    `  --role-name ${REMEDIATION_ROLE_NAME}`,
    '  --policy-name CompAI-AutoFix',
    `  --policy-document ${shellSingleQuote(policy)}`,
  ].join(' \\\n');
}
