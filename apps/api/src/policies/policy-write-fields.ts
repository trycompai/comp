import type { CreatePolicyDto } from './dto/create-policy.dto';
import type { UpdatePolicyDto } from './dto/update-policy.dto';

/**
 * Columns a policy create/update request may write. Acknowledgment state
 * (signedBy) and version pointers are written only by server logic.
 */
const EDITABLE_POLICY_FIELDS = [
  'name',
  'description',
  'status',
  'content',
  'frequency',
  'department',
  'isRequiredToSign',
  'reviewDate',
  'assigneeId',
  'approverId',
  'policyTemplateId',
  'isArchived',
  'displayFormat',
] as const;

type EditablePolicyField = (typeof EDITABLE_POLICY_FIELDS)[number];

export function pickEditablePolicyFields(
  dto: CreatePolicyDto | UpdatePolicyDto,
): Partial<Record<EditablePolicyField, unknown>> {
  const source: Record<string, unknown> = { ...dto };
  const picked: Partial<Record<EditablePolicyField, unknown>> = {};
  for (const field of EDITABLE_POLICY_FIELDS) {
    if (source[field] !== undefined) picked[field] = source[field];
  }
  return picked;
}
