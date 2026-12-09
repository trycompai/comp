import {
  evidenceFormDefinitionList,
  meetingSubTypeValues,
  toDbEvidenceFormType,
  toExternalEvidenceFormType,
} from '@trycompai/company';
import { db } from '@db';
import { ISO27001_FRAMEWORK_NAMES } from '../soa/utils/constants';
import { computePeopleScore } from './frameworks-people-score.helper';

const SIX_MONTHS_MS = 6 * 30 * 24 * 60 * 60 * 1000;

export { computeFrameworkComplianceScore } from './frameworks-compliance-score.helper';

const policySummary = (p: {
  id: string;
  name: string;
  status: string;
  signedBy: string[];
}) => ({
  id: p.id,
  name: p.name,
  status: p.status,
  signedByCount: p.signedBy.length,
});

/**
 * Overview scores under framework:read. Related policy and task rows are
 * summaries (id, name or title, status, and for policies the acknowledgment
 * count, never the member ids); findings come only with finding:read.
 */
export async function getOverviewScores(
  organizationId: string,
  { canReadFindings = false }: { canReadFindings?: boolean } = {},
) {
  const [allPolicies, allTasks, employees, onboarding, org, hipaaInstance] =
    await Promise.all([
      db.policy.findMany({
        where: { organizationId, isArchived: false, archivedAt: null },
        select: {
          id: true,
          name: true,
          status: true,
          isRequiredToSign: true,
          isArchived: true,
          signedBy: true,
        },
      }),
      db.task.findMany({
        where: { organizationId, archivedAt: null },
        select: { id: true, title: true, status: true },
      }),
      db.member.findMany({
        where: {
          organizationId,
          deactivated: false,
          isActive: true,
        },
        include: { user: true },
      }),
      db.onboarding.findUnique({
        where: { organizationId },
        select: { triggerJobId: true, triggerJobCompleted: true },
      }),
      db.organization.findUnique({
        where: { id: organizationId },
        select: {
          securityTrainingStepEnabled: true,
          deviceAgentStepEnabled: true,
          backgroundCheckStepEnabled: true,
        },
      }),
      db.frameworkInstance.findFirst({
        where: { organizationId, framework: { name: 'HIPAA' } },
        select: { id: true },
      }),
    ]);

  const securityTrainingStepEnabled = org?.securityTrainingStepEnabled === true;
  const deviceAgentStepEnabled = org?.deviceAgentStepEnabled === true;
  const backgroundCheckStepEnabled = org?.backgroundCheckStepEnabled === true;
  const hasHipaaFramework = !!hipaaInstance;

  const publishedPolicies = allPolicies.filter((p) => p.status === 'published');
  const draftPolicies = allPolicies.filter((p) => p.status === 'draft');
  const policiesInReview = allPolicies.filter(
    (p) => p.status === 'needs_review',
  );
  const unpublishedPolicies = allPolicies.filter(
    (p) => p.status === 'draft' || p.status === 'needs_review',
  );

  const doneTasks = allTasks.filter(
    (t) => t.status === 'done' || t.status === 'not_relevant',
  );
  const incompleteTasks = allTasks.filter(
    (t) => t.status === 'todo' || t.status === 'in_progress',
  );

  const people = await computePeopleScore({
    organizationId,
    allPolicies,
    employees,
    securityTrainingStepEnabled,
    deviceAgentStepEnabled,
    backgroundCheckStepEnabled,
    hasHipaaFramework,
  });

  return {
    policies: {
      total: allPolicies.length,
      published: publishedPolicies.length,
      draftPolicies: draftPolicies.map(policySummary),
      policiesInReview: policiesInReview.map(policySummary),
      unpublishedPolicies: unpublishedPolicies.map(policySummary),
    },
    tasks: {
      total: allTasks.length,
      done: doneTasks.length,
      incompleteTasks,
    },
    people,
    onboardingTriggerJobId: onboarding?.triggerJobCompleted ? null : (onboarding?.triggerJobId ?? null),
    documents: await computeDocumentsScore(organizationId),
    findings: canReadFindings
      ? await getOrganizationFindings(organizationId)
      : [],
  };
}

async function computeDocumentsScore(organizationId: string) {
  const [groupedStatuses, isoFrameworkInstances, settings] = await Promise.all([
    db.evidenceSubmission.groupBy({
      by: ['formType'],
      where: { organizationId },
      _max: { submittedAt: true },
    }),
    db.frameworkInstance.findMany({
      where: {
        organizationId,
        framework: {
          name: {
            in: ISO27001_FRAMEWORK_NAMES,
          },
        },
      },
      select: { frameworkId: true },
    }),
    db.evidenceFormSetting.findMany({
      where: { organizationId },
      select: { formType: true, isNotRelevant: true },
    }),
  ]);

  const notRelevantFormTypes = new Set(
    settings
      .filter((setting) => setting.isNotRelevant)
      .map((setting) => setting.formType),
  );
  const statuses: Record<
    string,
    { lastSubmittedAt: string | null; isNotRelevant: boolean }
  > = {};
  for (const form of evidenceFormDefinitionList) {
    const match = groupedStatuses.find(
      (entry) => entry.formType === toDbEvidenceFormType(form.type),
    );
    statuses[form.type] = {
      lastSubmittedAt: match?._max.submittedAt?.toISOString() ?? null,
      isNotRelevant: notRelevantFormTypes.has(toDbEvidenceFormType(form.type)),
    };
  }

  const includedForms = evidenceFormDefinitionList.filter(
    (f) => !f.hidden && !f.optional && !statuses[f.type]?.isNotRelevant,
  );
  const nonSOAOutstandingDocuments = includedForms.reduce((count, form) => {
    if (form.type === 'meeting') {
      const allMeetingsOutstanding = meetingSubTypeValues.every((subType) => {
        const lastSubmitted = statuses[subType]?.lastSubmittedAt;
        return (
          !lastSubmitted ||
          Date.now() - new Date(lastSubmitted).getTime() > SIX_MONTHS_MS
        );
      });
      return allMeetingsOutstanding ? count + 1 : count;
    }
    const lastSubmitted = statuses[form.type]?.lastSubmittedAt;
    const isOutstanding =
      !lastSubmitted ||
      Date.now() - new Date(lastSubmitted).getTime() > SIX_MONTHS_MS;
    return isOutstanding ? count + 1 : count;
  }, 0);

  const isoFrameworkIds = isoFrameworkInstances
    .map((instance) => instance.frameworkId)
    .filter((id): id is string => !!id);
  const hasSOADocumentRequirement = isoFrameworkIds.length > 0;

  let soaCompleted = false;
  if (hasSOADocumentRequirement) {
    const latestSOADocument = await db.sOADocument.findFirst({
      where: {
        organizationId,
        isLatest: true,
        frameworkId: { in: isoFrameworkIds },
      },
      select: {
        approvedAt: true,
        status: true,
      },
      orderBy: {
        updatedAt: 'desc',
      },
    });
    soaCompleted =
      latestSOADocument?.status === 'completed' &&
      !!latestSOADocument.approvedAt;
  }

  const soaTotalDocuments = hasSOADocumentRequirement ? 1 : 0;
  const soaOutstandingDocuments =
    hasSOADocumentRequirement && !soaCompleted ? 1 : 0;
  const totalDocuments = includedForms.length + soaTotalDocuments;
  const outstandingDocuments =
    nonSOAOutstandingDocuments + soaOutstandingDocuments;

  return {
    totalDocuments,
    completedDocuments: totalDocuments - outstandingDocuments,
    outstandingDocuments,
  };
}

async function getOrganizationFindings(organizationId: string) {
  const findings = await db.finding.findMany({
    where: { organizationId },
    include: {
      task: { select: { id: true, title: true } },
      evidenceSubmission: { select: { id: true, formType: true } },
    },
    orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
  });

  return findings.map((finding) => ({
    ...finding,
    evidenceFormType: toExternalEvidenceFormType(finding.evidenceFormType),
    evidenceSubmission: finding.evidenceSubmission
      ? {
          ...finding.evidenceSubmission,
          formType:
            toExternalEvidenceFormType(finding.evidenceSubmission.formType) ??
            'meeting',
        }
      : null,
  }));
}

export async function getCurrentMember(organizationId: string, userId: string) {
  const member = await db.member.findFirst({
    where: { userId, organizationId, deactivated: false },
    select: { id: true, role: true },
  });
  return member;
}
