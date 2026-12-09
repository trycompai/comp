import { getAcceptedBodyKeys } from './audit-log.body-keys';
import { PoliciesController } from '../policies/policies.controller';
import { TasksController } from '../tasks/tasks.controller';
import { EvidenceFormsController } from '../evidence-forms/evidence-forms.controller';

jest.mock('@db', () => ({ ...jest.requireActual('@prisma/client'), db: {} }));
jest.mock('../auth/auth.server', () => ({ auth: { api: {} } }));
jest.mock('@trigger.dev/sdk', () => ({
  auth: { createPublicToken: jest.fn() },
  tasks: { trigger: jest.fn() },
  task: jest.fn(),
  schemaTask: jest.fn(),
  schedules: { task: jest.fn() },
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));
jest.mock('@ai-sdk/openai', () => ({ openai: jest.fn() }));
jest.mock('ai', () => ({ streamText: jest.fn(), convertToModelMessages: jest.fn() }));
jest.mock('@trycompai/auth', () => ({
  BUILT_IN_ROLE_PERMISSIONS: {},
  BUILT_IN_ROLE_OBLIGATIONS: {},
  statement: {},
}));

// Real handlers whose body is an inline type: their member references must stay
// in the audit row, so each lists its accepted keys with @AuditBodyKeys.
describe('audit body keys of inline-typed routes', () => {
  it('keeps assignee and approver keys of the task routes', () => {
    const keysOf = (handlerName: string) =>
      getAcceptedBodyKeys({ controllerClass: TasksController, handlerName });

    expect(keysOf('createTask')?.size).toBe(8);
    expect(keysOf('createTask')?.has('assigneeId')).toBe(true);
    expect(keysOf('updateTasksAssignee')).toEqual(
      new Set(['taskIds', 'assigneeId']),
    );
    expect(keysOf('updateTask')?.has('assigneeId')).toBe(true);
    expect(keysOf('updateTask')?.has('approverId')).toBe(true);
    expect(keysOf('bulkSubmitForReview')).toEqual(
      new Set(['taskIds', 'approverId']),
    );
    expect(keysOf('submitForReview')).toEqual(new Set(['approverId']));
  });

  it('keeps the approver key of the policy change routes', () => {
    for (const handlerName of ['acceptPolicyChanges', 'denyPolicyChanges']) {
      expect(
        getAcceptedBodyKeys({ controllerClass: PoliciesController, handlerName }),
      ).toEqual(new Set(['approverId', 'comment']));
    }
  });

  // Form submissions include whistleblower reports; none of their content is logged.
  it('records no body keys of evidence form submissions', () => {
    expect(
      getAcceptedBodyKeys({
        controllerClass: EvidenceFormsController,
        handlerName: 'submitForm',
      }),
    ).toEqual(new Set());
  });
});
