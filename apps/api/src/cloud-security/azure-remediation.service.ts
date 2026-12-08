import { Injectable, Logger } from '@nestjs/common';
import { db } from '@db';
import { CredentialVaultService } from '../integration-platform/services/credential-vault.service';
import { OAuthCredentialsService } from '../integration-platform/services/oauth-credentials.service';
import { AiRemediationService } from './ai-remediation.service';
import { AzureSecurityService } from './providers/azure-security.service';
import {
  executeAzurePlanSteps,
  validateAzurePlanSteps,
} from './azure-command-executor';
import type { AzureApiStep } from './azure-ai-remediation.prompt';
import {
  azureCreatedResource,
  checkAzureStepPolicy,
} from './azure-command-policy';
import {
  type ApprovedCloudPlan,
  approvedPlanPreview,
  type CheckCloudStep,
  createdBy,
  guidedPreview,
  prepareApprovedPlan,
  prepareReadSteps,
  refusedPlanPreview,
  scopeAccountId,
} from './cloud-remediation-plan';
import { observedState } from './cloud-request-body';
import { verifyPlanApproval } from './remediation-plan-approval';
import {
  type AzureServices,
  loadAzureContext,
} from './azure-remediation-context';
import { executeApprovedAzurePlan } from './azure-remediation-execute';
import { rollbackAzureAction } from './azure-remediation-rollback';
import { checkStoredHttpRollback } from './http-rollback-guard';

interface FindingParams {
  connectionId: string;
  organizationId: string;
  checkResultId: string;
  remediationKey: string;
}

@Injectable()
export class AzureRemediationService {
  private readonly logger = new Logger(AzureRemediationService.name);

  constructor(
    private readonly credentialVaultService: CredentialVaultService,
    private readonly oauthCredentialsService: OAuthCredentialsService,
    private readonly aiRemediationService: AiRemediationService,
    private readonly azureSecurityService: AzureSecurityService,
  ) {}

  private get services(): AzureServices {
    return {
      credentialVaultService: this.credentialVaultService,
      oauthCredentialsService: this.oauthCredentialsService,
      azureSecurityService: this.azureSecurityService,
    };
  }

  async getCapabilities(params: {
    connectionId: string;
    organizationId: string;
  }) {
    const connection = await db.integrationConnection.findFirst({
      where: {
        id: params.connectionId,
        organizationId: params.organizationId,
        status: 'active',
      },
      include: { provider: true },
    });
    const credentials =
      connection?.provider.slug === 'azure'
        ? await this.credentialVaultService.getDecryptedCredentials(
            params.connectionId,
          )
        : null;
    return {
      enabled: Boolean(credentials?.access_token || credentials?.clientId),
      aiPowered: true,
      remediations: [],
    };
  }

  /**
   * Generates a plan, reads the real state with the allowed read steps,
   * refines the plan, and checks it against the remediation policy. The
   * approved plan is returned with its exact requests and signed, so execute
   * runs exactly what the user reviewed.
   */
  async previewRemediation(params: FindingParams) {
    const { finding, accessToken, scope } = await loadAzureContext({
      ...this.services,
      ...params,
    });

    const plan = await this.aiRemediationService.generateAzureFixPlan(finding);
    if (!plan.canAutoFix) return guidedPreview(plan);

    // Filled by the preview reads: what a rollback may restore.
    let observed = new Map<string, unknown>();
    const check: CheckCloudStep = ({ step, phase, fixSteps }) =>
      Promise.resolve(
        checkAzureStepPolicy({
          step,
          phase,
          scope,
          created: createdBy(fixSteps, azureCreatedResource),
          observed,
        }),
      );

    // Read steps run before the user approves anything, so only those that
    // pass the read-only policy run; the rest are dropped before any request.
    const reads = await prepareReadSteps({
      steps: plan.readSteps,
      check,
      validate: validateAzurePlanSteps,
    });
    if (reads.dropped.length > 0) {
      this.logger.warn(
        `Dropped read steps outside the read-only policy: ${reads.dropped.join('; ')}`,
      );
    }

    let planToApprove = plan;
    if (reads.steps.length > 0) {
      const readResult = await executeAzurePlanSteps({
        steps: reads.steps,
        accessToken,
        phase: 'read',
        scope,
      });
      const realState: Record<string, unknown> = {};
      for (const r of readResult.results) {
        if (r.success && r.response) realState[r.step.purpose] = r.response;
      }
      observed = observedState(
        readResult.results.map((r) => ({
          url: r.step.url,
          response: r.response,
        })),
      );
      if (Object.keys(realState).length > 0) {
        planToApprove = await this.aiRemediationService.refineAzureFixPlan({
          finding,
          originalPlan: plan,
          realAzureState: realState,
        });
      }
    }

    // The refined plan can flip canAutoFix to false after seeing real state.
    if (!planToApprove.canAutoFix) return guidedPreview(planToApprove);

    const prepared = await prepareApprovedPlan({
      plan: planToApprove,
      readSteps: reads.steps,
      check,
      validate: validateAzurePlanSteps,
      createdResource: azureCreatedResource,
    });
    if (!prepared.ok) {
      this.logger.warn(
        `Refused Azure fix plan for ${finding.findingKey}: ${prepared.problems.join('; ')}`,
      );
      return refusedPlanPreview({
        plan: planToApprove,
        remediation: finding.remediation,
      });
    }

    return approvedPlanPreview({
      ...params,
      accountId: scopeAccountId(scope.subscriptionIds),
      remediation: finding.remediation,
      plan: planToApprove,
      approvedPlan: prepared.value,
    });
  }

  /**
   * Runs exactly the plan signed by the preview. The plan is never
   * regenerated or repaired here, so what runs is what was acknowledged; every
   * request is checked against the policy again right before it is sent.
   */
  async executeRemediation(
    params: FindingParams & {
      userId: string;
      acknowledgment?: string;
      approvalToken?: string;
    },
  ) {
    if (params.acknowledgment !== 'acknowledged') {
      throw new Error(
        'Acknowledgment is required before executing any remediation.',
      );
    }
    const { finding, accessToken, scope } = await loadAzureContext({
      ...this.services,
      ...params,
    });
    // The plan only runs on the subscriptions it was previewed for.
    const { plan } = verifyPlanApproval<ApprovedCloudPlan>({
      token: params.approvalToken,
      organizationId: params.organizationId,
      connectionId: params.connectionId,
      checkResultId: params.checkResultId,
      remediationKey: params.remediationKey,
      accountId: scopeAccountId(scope.subscriptionIds),
    });

    const action = await db.remediationAction.create({
      data: {
        connectionId: params.connectionId,
        organizationId: params.organizationId,
        checkResultId: params.checkResultId,
        remediationKey: params.remediationKey,
        resourceId: finding.resourceId || params.checkResultId,
        resourceType: finding.resourceType || 'azure-resource',
        previousState: {},
        appliedState: {},
        status: 'executing',
        riskLevel: plan.risk,
        acknowledgmentText: params.acknowledgment,
        acknowledgedAt: new Date(),
        initiatedById: params.userId,
      },
    });

    return executeApprovedAzurePlan({
      actionId: action.id,
      plan,
      finding,
      accessToken,
      scope,
    });
  }

  async rollbackRemediation(params: {
    actionId: string;
    organizationId: string;
  }) {
    const action = await db.remediationAction.findFirst({
      where: {
        id: params.actionId,
        organizationId: params.organizationId,
        status: { in: ['success', 'unverified'] },
      },
    });
    if (!action) {
      throw new Error('Remediation action not found or cannot be rolled back.');
    }

    const appliedState = action.appliedState as Record<string, unknown> | null;
    const rollbackSteps = (appliedState?.rollbackSteps ?? []) as AzureApiStep[];
    if (rollbackSteps.length === 0) {
      throw new Error('No rollback steps available for this action.');
    }

    // Re-check the stored steps before any API call.
    const createdResourceUrls = checkStoredHttpRollback({
      appliedState,
      rollbackSteps,
    });

    const { accessToken, scope } = await loadAzureContext({
      ...this.services,
      connectionId: action.connectionId,
      organizationId: action.organizationId,
      checkResultId: action.checkResultId,
    });

    return rollbackAzureAction({
      action,
      appliedState,
      rollbackSteps,
      createdResourceUrls,
      accessToken,
      scope,
    });
  }
}
