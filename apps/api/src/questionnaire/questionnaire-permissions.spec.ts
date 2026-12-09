jest.mock('../auth/auth.server', () => ({
  auth: { api: { getSession: jest.fn() } },
}));

jest.mock('@trycompai/auth', () => ({
  statement: {},
  ac: {},
  allRoles: {},
  BUILT_IN_ROLE_PERMISSIONS: {},
}));

jest.mock('@/vector-store/lib', () => ({
  syncOrganizationEmbeddings: jest.fn(),
  findSimilarContentBatch: jest.fn(),
}));

jest.mock('@/trigger/questionnaire/answer-question-helpers', () => ({
  generateAnswerFromContent: jest.fn(),
}));

jest.mock('../trust-portal/email.service', () => ({
  TrustPortalEmailService: jest.fn(),
}));

jest.mock('../email/resend', () => ({
  sendEmail: jest.fn(),
}));

jest.mock('@db', () => ({ db: {} }));

jest.mock('../trust-portal/trust-framework-visibility', () => ({
  isNativeFrameworkShown: jest.fn(),
}));

import { PERMISSIONS_KEY } from '../auth/permission.guard';
import { AUDIT_READ_KEY } from '../audit/skip-audit-log.decorator';
import { QuestionnaireController } from './questionnaire.controller';

const handlerOf = (name: keyof QuestionnaireController) =>
  QuestionnaireController.prototype[name] as unknown as object;

describe('QuestionnaireController write-route permissions', () => {
  it.each(['autoAnswerAndExport', 'parseQuestionnaire'] as const)(
    '%s requires questionnaire:create and is audited as a mutation',
    (name) => {
      expect(Reflect.getMetadata(PERMISSIONS_KEY, handlerOf(name))).toEqual([
        { resource: 'questionnaire', actions: ['create'] },
      ]);
      expect(Reflect.getMetadata(AUDIT_READ_KEY, handlerOf(name))).toBeUndefined();
    },
  );
});
