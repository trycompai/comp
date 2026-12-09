import type { AuthContext } from '@/auth/types';
import { db } from '@db';
import { ForbiddenException } from '@nestjs/common';
import { permissionsGrant, resolveRolePermissions } from '../auth/app-access';
import {
  evidenceFormDefinitions,
  type EvidenceFormType,
} from './evidence-forms.definitions';

async function holdsEvidenceCreate(params: {
  organizationId: string;
  authContext: AuthContext;
}): Promise<boolean> {
  const { authContext } = params;
  if (authContext.isPlatformAdmin) return true;
  if (authContext.isApiKey || authContext.isServiceToken) {
    return authContext.apiKeyScopes?.includes('evidence:create') ?? false;
  }
  const roles = authContext.userRoles ?? [];
  if (roles.length === 0) return false;
  const permissions = await resolveRolePermissions(params.organizationId, roles);
  return permissionsGrant(permissions, 'evidence', 'create');
}

async function isPortalFormEnabled(params: {
  organizationId: string;
  formType: EvidenceFormType;
}): Promise<boolean> {
  const organization = await db.organization.findUnique({
    where: { id: params.organizationId },
    select: { accessRequestFormEnabled: true, whistleblowerReportEnabled: true },
  });
  if (!organization) return false;
  if (params.formType === 'access-request') {
    return organization.accessRequestFormEnabled;
  }
  if (params.formType === 'whistleblower-report') {
    return organization.whistleblowerReportEnabled;
  }
  return true;
}

/**
 * Portal permissions allow submitting only portal-accessible forms that the
 * organization has enabled. Every other form needs evidence:create, the same
 * permission as upload-submission.
 */
export async function assertCanSubmitEvidenceForm(params: {
  organizationId: string;
  formType: EvidenceFormType;
  authContext: AuthContext;
}): Promise<void> {
  if (await holdsEvidenceCreate(params)) return;

  if (!evidenceFormDefinitions[params.formType].portalAccessible) {
    throw new ForbiddenException(
      'Submitting this form requires the evidence:create permission',
    );
  }
  if (!(await isPortalFormEnabled(params))) {
    throw new ForbiddenException('This form is disabled for the organization');
  }
}
