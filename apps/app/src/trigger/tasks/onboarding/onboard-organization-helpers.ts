import { createGatewayProvider } from '@ai-sdk/gateway';
import {
  Departments,
  FrameworkEditorFramework,
  Impact,
  Likelihood,
  Risk,
  RiskCategory,
  RiskStatus,
  RiskTreatmentType,
  VendorCategory,
  VendorStatus,
} from '@db';
import { db } from '@db/server';
import { logger, metadata, tasks } from '@trigger.dev/sdk';
import { generateObject, jsonSchema } from 'ai';

const gateway = createGatewayProvider({
  baseURL: process.env.AI_GATEWAY_BASE_URL,
});
const ONBOARDING_MODEL = 'google/gemini-3-flash' as const;
import axios from 'axios';
import { z } from 'zod';
import type { researchVendor } from '../scrape/research';
import {
  applyMitigationPlanFields,
  mirrorActiveDescriptionIntoMap,
} from '@/lib/strategy-descriptions';
import {
  CUSTOM_ONBOARDING_VENDOR_DESCRIPTION,
  SELECTED_ONBOARDING_VENDOR_DESCRIPTION,
} from '@/trigger/tasks/auditor/generate-auditor-content-prompts';
import { buildCitationsHeading } from './build-citations-heading';
import { RISK_MITIGATION_PROMPT } from './prompts/risk-mitigation';
import {
  citationSuffix,
  GAP_HINT_BY_RISK_CATEGORY,
  selectMitigationCitations,
  type MitigationCitation,
} from './select-mitigation-citations';
import { updatePolicy } from './update-policy';

type VendorForRiskAssessmentTrigger = {
  id: string;
  name: string;
  website: string | null;
};

// Types
export type ContextItem = {
  question: string;
  answer: string;
};

export type PolicyContext = {
  name: string;
  description: string | null;
};

export type VendorData = {
  vendor_name: string;
  vendor_website: string;
  vendor_description: string;
  category: VendorCategory;
  inherent_probability: Likelihood;
  inherent_impact: Impact;
  residual_probability: Likelihood;
  residual_impact: Impact;
};

export type RiskData = {
  risk_name: string;
  risk_description: string;
  risk_treatment_strategy: RiskTreatmentType;
  risk_treatment_strategy_description: string;
  risk_residual_probability: Likelihood;
  risk_residual_impact: Impact;
  category: RiskCategory;
  department: Departments;
};

type OrganizationRecord = NonNullable<Awaited<ReturnType<typeof db.organization.findUnique>>>;

type OrganizationContextResult = {
  organization: OrganizationRecord;
  questionsAndAnswers: ContextItem[];
  policies: { id: string; name: string; description: string | null }[];
};

// Baseline risks that must always exist for every organization regardless of frameworks
const BASELINE_RISKS: Array<{
  title: string;
  description: string;
  category: RiskCategory;
  department: Departments;
  status: RiskStatus;
}> = [
  {
    title: 'Intentional Fraud and Misuse',
    description:
      'Intentional misrepresentation or deception by an internal actor (employee, contractor) or by the organization as a whole, for the purpose of achieving an unauthorized or improper gain.',
    category: RiskCategory.governance,
    department: Departments.gov,
    // Pending (not closed) so the user reviews + signs off before the risk
    // shows up as resolved — same rule we apply after AI mitigation.
    status: RiskStatus.pending,
  },
];

/**
 * Ensures baseline risks are present for the organization.
 * Creates them if missing. Returns the list of risks that were created.
 */
export async function ensureBaselineRisks(organizationId: string): Promise<Risk[]> {
  const created: Risk[] = [];

  for (const base of BASELINE_RISKS) {
    const existing = await db.risk.findFirst({
      where: {
        organizationId,
        title: base.title,
      },
    });

    if (!existing) {
      const risk = await db.risk.create({
        data: {
          title: base.title,
          description: base.description,
          category: base.category,
          department: base.department,
          status: base.status,
          organizationId,
        },
      });
      created.push(risk);
      logger.info(`Created baseline risk: ${risk.id} (${risk.title})`);
    }
  }

  return created;
}

type GroundingTask = { title: string; status: string };
type GroundingControl = { code: string; name: string; framework: string };

/**
 * Loads tasks + deduped controls linked to a risk for use as grounding context
 * in the mitigation-plan prompt. Returns null if the risk doesn't exist.
 */
async function loadRiskGroundingContext(
  riskId: string,
  organizationId: string,
): Promise<{
  linkedTasks: GroundingTask[];
  linkedControls: GroundingControl[];
} | null> {
  // Order tasks by createdAt then id, and the controls inside each task
  // the same way, so the citation selection (which preserves input order
  // for determinism) produces identical output across re-runs. Without
  // these `orderBy` clauses Prisma returns relation rows in undefined
  // order — see Cubic finding #40 on PR #2671.
  const risk = await db.risk.findFirst({
    where: { id: riskId, organizationId },
    include: {
      tasks: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          title: true,
          status: true,
          controls: {
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              name: true,
              requirementsMapped: {
                orderBy: [{ id: 'asc' }],
                select: {
                  frameworkInstance: {
                    select: { framework: { select: { name: true } } },
                  },
                  requirement: { select: { identifier: true } },
                  customRequirement: { select: { identifier: true } },
                },
              },
            },
          },
        },
      },
    },
  });

  if (!risk) return null;

  const linkedTasks: GroundingTask[] = risk.tasks.map((t) => ({
    title: t.title,
    status: t.status,
  }));

  const seen = new Set<string>();
  const linkedControls: GroundingControl[] = [];
  for (const t of risk.tasks) {
    for (const c of t.controls) {
      const mapping = c.requirementsMapped[0];
      const code =
        mapping?.requirement?.identifier ?? mapping?.customRequirement?.identifier ?? c.id;
      const framework = mapping?.frameworkInstance?.framework?.name ?? 'Custom';
      const key = `${code}|${c.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      linkedControls.push({ code, name: c.name, framework });
    }
  }

  return { linkedTasks, linkedControls };
}

function vendorCompliancePostureBlock(vendor: {
  status: string;
  complianceBadges: unknown;
}): string {
  if (vendor.status !== 'assessed') {
    return `Assessment status: ${vendor.status} (no verified compliance signal yet).`;
  }
  if (!Array.isArray(vendor.complianceBadges) || vendor.complianceBadges.length === 0) {
    return 'No verified compliance certifications.';
  }
  const lines = (vendor.complianceBadges as Array<{ type: string; verified?: boolean }>).map(
    (b) => `- ${b.type}${b.verified ? ' (verified)' : ' (claimed)'}`,
  );
  return `Compliance posture:\n${lines.join('\n')}`;
}

/**
 * Loads tasks, deduped controls, and a compliance posture block for a vendor.
 * Returns null if the vendor doesn't exist.
 */
async function loadVendorGroundingContext(
  vendorId: string,
  organizationId: string,
): Promise<{
  linkedTasks: GroundingTask[];
  linkedControls: GroundingControl[];
  compliancePosture: string;
} | null> {
  // Same orderBy as the risk loader — see Cubic finding #40.
  const vendor = await db.vendor.findFirst({
    where: { id: vendorId, organizationId },
    include: {
      tasks: {
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          title: true,
          status: true,
          controls: {
            orderBy: [{ name: 'asc' }, { id: 'asc' }],
            select: {
              id: true,
              name: true,
              requirementsMapped: {
                orderBy: [{ id: 'asc' }],
                select: {
                  frameworkInstance: {
                    select: { framework: { select: { name: true } } },
                  },
                  requirement: { select: { identifier: true } },
                  customRequirement: { select: { identifier: true } },
                },
              },
            },
          },
        },
      },
    },
  });
  if (!vendor) return null;

  const linkedTasks: GroundingTask[] = vendor.tasks.map((t) => ({
    title: t.title,
    status: t.status,
  }));

  const seen = new Set<string>();
  const linkedControls: GroundingControl[] = [];
  for (const t of vendor.tasks) {
    for (const c of t.controls) {
      const mapping = c.requirementsMapped[0];
      const code =
        mapping?.requirement?.identifier ?? mapping?.customRequirement?.identifier ?? c.id;
      const framework = mapping?.frameworkInstance?.framework?.name ?? 'Custom';
      const key = `${code}|${c.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      linkedControls.push({ code, name: c.name, framework });
    }
  }

  return {
    linkedTasks,
    linkedControls,
    compliancePosture: vendorCompliancePostureBlock({
      status: vendor.status,
      complianceBadges: vendor.complianceBadges,
    }),
  };
}

/**
 * Builds the citations block of the user prompt — a numbered list the LLM
 * uses as a 1:1 mapping between sentences[i] and citations[i].
 */
function formatCitationsBlock(citations: MitigationCitation[]): string {
  return citations
    .map((c, i) => {
      const idx = i + 1;
      switch (c.kind) {
        case 'control':
          return `${idx}. CONTROL — code: ${c.code}, name: ${c.name}`;
        case 'task':
          return `${idx}. TASK — name: ${c.name}, status: ${c.status}`;
        case 'policy':
          return `${idx}. POLICY — name: ${c.name}`;
        case 'gap':
          return `${idx}. GAP — recommend adding ${c.controlTypeHint} control`;
      }
    })
    .join('\n');
}

const sentencesSchema = z.object({
  sentences: z.array(z.string().min(8).max(200)).length(5),
});

/**
 * Combines deterministic citations with LLM-generated sentences into the
 * final treatment-plan body that gets persisted to
 * `treatmentStrategyDescription`.
 *
 * The intro line is built from the actual citations so it can never lie
 * about counts/kinds — e.g. "through 3 controls, 1 task, and 1 recommended
 * gap" reflects exactly what's in the bullets below.
 */
function combineSentencesWithCitations({
  treatmentStrategy,
  sentences,
  citations,
  linkedTotals,
}: {
  treatmentStrategy: string;
  sentences: string[];
  citations: MitigationCitation[];
  /**
   * Full linked-work totals for the entity. The heading reports these so
   * the prose matches the Linked Work column, even when the bullets are a
   * curated subset (max 3 controls + 2 tasks).
   */
  linkedTotals: { controls: number; tasks: number };
}): string {
  const bullets = sentences.map(
    (sentence, i) => `- ${sentence.trim()}${citationSuffix(citations[i])}`,
  );
  return [
    `Treatment plan (${treatmentStrategy})`,
    buildCitationsHeading({ citations, linkedTotals }),
    ...bullets,
  ].join('\n');
}


/**
 * Revalidates the organization path for cache busting
 */
export async function revalidateOrganizationPath(organizationId: string): Promise<void> {
  try {
    logger.info(`Revalidating path ${process.env.BETTER_AUTH_URL}/${organizationId}`);
    const revalidateResponse = await axios.post(
      `${process.env.BETTER_AUTH_URL}/api/revalidate/path`,
      {
        path: `${process.env.BETTER_AUTH_URL}/${organizationId}`,
        secret: process.env.REVALIDATION_SECRET,
        type: 'layout',
      },
    );

    if (!revalidateResponse.data?.revalidated) {
      logger.error(`Failed to revalidate path: ${revalidateResponse.statusText}`);
      logger.error(revalidateResponse.data);
    } else {
      logger.info('Revalidated path successfully');
    }
  } catch (err) {
    logger.error('Error revalidating path', { err });
  }
}

/**
 * Fetches organization data and context
 */
export async function getOrganizationContext(
  organizationId: string,
): Promise<OrganizationContextResult> {
  const [organization, contextHub, policies] = await Promise.all([
    db.organization.findUnique({
      where: { id: organizationId },
    }),
    db.context.findMany({
      where: { organizationId },
    }),
    db.policy.findMany({
      where: { organizationId },
      select: { id: true, name: true, description: true },
    }),
  ]);

  if (!organization) {
    throw new Error(`Organization ${organizationId} not found`);
  }

  const questionsAndAnswers = contextHub.map((context) => ({
    question: context.question,
    answer: context.answer,
  }));

  const typedPolicies = policies as Array<{
    id: string;
    name: string;
    description: string | null;
  }>;

  return { organization, questionsAndAnswers, policies: typedPolicies };
}

type CustomVendorEntry = {
  name: string;
  website?: string;
};

/**
 * Parses all selected vendors from context
 * Returns the full list of all vendors (from software field) and custom vendor URL map
 */
function parseAllSelectedVendors(
  questionsAndAnswers: ContextItem[],
): { 
  allVendorNames: string[]; 
  customVendors: CustomVendorEntry[]; 
  urlMap: Map<string, string>;
} {
  const allVendorNames: string[] = [];
  const customVendors: CustomVendorEntry[] = [];
  const urlMap = new Map<string, string>();

  // Find the software answer (contains ALL selected vendor names as comma-separated)
  const softwareEntry = questionsAndAnswers.find(
    (qa) => qa.question === 'What software do you use?',
  );

  if (softwareEntry && softwareEntry.answer) {
    // Parse comma-separated vendor names
    const names = softwareEntry.answer.split(',').map((n) => n.trim()).filter(Boolean);
    allVendorNames.push(...names);
  }

  // Find the custom vendors context entry (contains URLs for custom vendors)
  const customVendorsEntry = questionsAndAnswers.find(
    (qa) => qa.question === 'What are your custom vendors and their websites?',
  );

  if (customVendorsEntry) {
    try {
      const parsed = JSON.parse(customVendorsEntry.answer) as CustomVendorEntry[];

      for (const vendor of parsed) {
        customVendors.push(vendor);
        // Also add custom vendor names to allVendorNames so they're included in the fallback loop
        // This ensures custom vendors are created even if AI fails to extract them
        if (!allVendorNames.some((n) => n.toLowerCase() === vendor.name.toLowerCase())) {
          allVendorNames.push(vendor.name);
        }
        if (vendor.website && vendor.website.trim()) {
          // Store lowercase name for case-insensitive matching
          urlMap.set(vendor.name.toLowerCase(), vendor.website.trim());
        }
      }
    } catch (e) {
      logger.warn('Failed to parse custom vendors from context', { error: e });
    }
  }

  return { allVendorNames, customVendors, urlMap };
}

/**
 * Extracts vendors from context using AI
 */
export async function extractVendorsFromContext(
  questionsAndAnswers: ContextItem[],
): Promise<VendorData[]> {
  // Parse all selected vendors from context
  const { allVendorNames, customVendors, urlMap: customVendorUrls } = parseAllSelectedVendors(questionsAndAnswers);

  // Create a set of custom vendor names for quick lookup
  const customVendorNameSet = new Set(customVendors.map((v) => v.name.toLowerCase()));

  const { object } = await generateObject({
    model: gateway(ONBOARDING_MODEL),
    schema: jsonSchema({
      type: 'object',
      properties: {
        vendors: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              vendor_name: { type: 'string', description: 'The official company name (e.g. "Anthropic", not "Claude")' },
              original_name: { type: 'string', description: 'The name as it appeared in the user input (e.g. "Claude")' },
              vendor_website: { type: 'string' },
              vendor_description: { type: 'string' },
              category: { type: 'string', enum: Object.values(VendorCategory) },
              inherent_probability: { type: 'string', enum: Object.values(Likelihood) },
              inherent_impact: { type: 'string', enum: Object.values(Impact) },
              residual_probability: { type: 'string', enum: Object.values(Likelihood) },
              residual_impact: { type: 'string', enum: Object.values(Impact) },
            },
            required: [
              'vendor_name',
              'original_name',
              'vendor_website',
              'vendor_description',
              'category',
              'inherent_probability',
              'inherent_impact',
              'residual_probability',
              'residual_impact',
            ],
            additionalProperties: false,
          },
        },
      },
      required: ['vendors'],
      additionalProperties: false,
    }),
    system: [
      'Extract vendor names from the following questions and answers. Return their name (grammar-correct), website, description, category, inherent probability, inherent impact, residual probability, and residual impact.',
      'IMPORTANT: For vendor_name, always use the parent company name, not the product name (e.g. "Anthropic" not "Claude", "OpenAI" not "ChatGPT"). Set original_name to the name as it appeared in the user input.',
      '',
      'INHERENT RISK SCORING — read carefully and apply consistently.',
      '',
      'You are estimating inherent risk from the user\'s onboarding answers ONLY. You do not have access to the vendor\'s public security posture (certifications, breach history, etc.) — a separate research step fills that in later. Score conservatively from the SIGNALS in the user\'s answers, not from your own knowledge of the vendor.',
      '',
      'Default both probability and impact to MIDDLE (possible × moderate → ~5/10) unless a signal in the user\'s answers tells you otherwise. Only deviate when the answers explicitly point to a higher or lower band.',
      '',
      'Signals that LOWER inherent_probability:',
      '- The user describes the vendor as a managed service they trust for similar infra elsewhere',
      '- The user says they\'ve completed their own due diligence (SOC 2 review, security questionnaire) on this vendor',
      '- The vendor is mentioned only as a passive utility (e.g. analytics for marketing pages, no customer data)',
      'Signals that RAISE inherent_probability:',
      '- The user describes ongoing concerns or past incidents with the vendor',
      '- The vendor handles a category the user explicitly flags as risky',
      '- The vendor is described as a small/early-stage provider OR self-hosted by the user',
      '',
      'Signals that LOWER inherent_impact:',
      '- The vendor is used in a non-production / preview / sandbox capacity only',
      '- The user describes the vendor as handling no customer data, no PII, no auth',
      '- There is a documented fallback / alternative the user can swap to',
      'Signals that RAISE inherent_impact:',
      '- The vendor is described as production infrastructure (cloud, database, identity, payments)',
      '- The vendor processes PHI, payments, source code, auth secrets, or PII at scale',
      '- The user says they cannot easily replace the vendor',
      '',
      'When the user simply NAMES the vendor with no further context, you have NO signal — return (possible, moderate). Do not infer risk from the vendor\'s name or your prior knowledge of the company; the research step will refine the score later with actual posture data.',
      '',
      'residual_probability / residual_impact: default to the same level as inherent. Only LOWER residual when the user\'s answers describe their OWN compensating controls (their own MFA enforcement, network segmentation, data encryption at rest, etc.) — NOT the vendor\'s controls.',
    ].join('\n'),
    prompt: questionsAndAnswers.map((q) => `${q.question}\n${q.answer}`).join('\n'),
  });

  const rawVendors = (object as { vendors: (VendorData & { original_name?: string })[] }).vendors;

  // Strip original_name from the vendor data and build the final list
  const vendors: VendorData[] = [];
  const extractedVendorNames = new Set<string>();

  for (const { original_name, ...vendor } of rawVendors) {
    vendors.push(vendor);

    // Track both the canonical name and the original user input name
    extractedVendorNames.add(vendor.vendor_name.toLowerCase());
    if (original_name) {
      extractedVendorNames.add(original_name.toLowerCase());
    }

    // Merge custom vendor URLs - check both canonical and original names
    const customUrl =
      customVendorUrls.get(vendor.vendor_name.toLowerCase()) ??
      (original_name ? customVendorUrls.get(original_name.toLowerCase()) : undefined);
    if (customUrl) {
      logger.info(`Using custom URL for vendor ${vendor.vendor_name}: ${customUrl}`);
      vendor.vendor_website = customUrl;
    }
  }

  // Ensure ALL vendors from the software field are added (not just custom ones)
  // This catches any vendors the AI failed to extract
  for (const vendorName of allVendorNames) {
    if (!extractedVendorNames.has(vendorName.toLowerCase())) {
      const isCustom = customVendorNameSet.has(vendorName.toLowerCase());
      const customUrl = customVendorUrls.get(vendorName.toLowerCase());
      
      logger.info(`Adding vendor not extracted by AI: ${vendorName} (custom: ${isCustom})`);
      
      // Create a vendor entry with default risk values
      vendors.push({
        vendor_name: vendorName,
        vendor_website: customUrl || '',
        vendor_description: isCustom
          ? CUSTOM_ONBOARDING_VENDOR_DESCRIPTION
          : SELECTED_ONBOARDING_VENDOR_DESCRIPTION,
        category: VendorCategory.other,
        inherent_probability: Likelihood.possible,
        inherent_impact: Impact.moderate,
        residual_probability: Likelihood.possible,
        residual_impact: Impact.moderate,
      });
      
      // Add to extracted set to avoid duplicates
      extractedVendorNames.add(vendorName.toLowerCase());
    }
  }

  return vendors;
}

/**
 * Creates a risk mitigation comment for a vendor.
 *
 * The 5 citations are picked deterministically by `selectMitigationCitations`
 * (controls → tasks → policies → gap fillers). The LLM only produces 5 prose
 * sentences via `generateObject`; the (Control/Task/Policy/gap) suffixes are
 * appended programmatically so they cannot be hallucinated.
 */
export async function createVendorRiskComment(
  vendor: any,
  policies: PolicyContext[],
  organizationId: string,
  authorId: string,
): Promise<void> {
  const grounding = await loadVendorGroundingContext(vendor.id, organizationId);

  const citations = selectMitigationCitations({
    linkedControls: grounding?.linkedControls.map((c) => ({ code: c.code, name: c.name })) ?? [],
    linkedTasks: grounding?.linkedTasks.map((t) => ({ name: t.title, status: t.status })) ?? [],
    policies: policies.map((p) => ({ name: p.name })),
    // Vendors don't have a RiskCategory; their plan always centers on
    // third-party / vendor-management style mitigations.
    gapHint: 'third-party',
  });

  const compliancePostureBlock =
    grounding?.compliancePosture ?? `Assessment status: ${vendor.status ?? 'unknown'}.`;

  const userPrompt = `Vendor: ${vendor.name} (${vendor.category})
Description: ${vendor.description ?? 'unspecified'}
Website: ${vendor.website ?? 'unspecified'}
Status: ${vendor.status ?? 'unknown'}

Vendor Compliance Posture:
${compliancePostureBlock}

Citations (write one sentence per item, in order):
${formatCitationsBlock(citations)}`;

  const result = await generateObject({
    model: gateway(ONBOARDING_MODEL),
    system: RISK_MITIGATION_PROMPT,
    prompt: userPrompt,
    schema: sentencesSchema,
  });

  // See createRiskMitigationComment — pin the prose label to 'mitigate'
  // since the saved strategy is forced to mitigate by
  // `applyMitigationPlanFields` below.
  const finalText = combineSentencesWithCitations({
    treatmentStrategy: 'mitigate',
    sentences: result.object.sentences,
    citations,
    linkedTotals: {
      controls: grounding?.linkedControls.length ?? 0,
      tasks: grounding?.linkedTasks.length ?? 0,
    },
  });

  // The AI generated a mitigation plan — force the strategy to mitigate
  // so the plan lands in the correct slot, even if the vendor was
  // previously on Accept / Transfer / Avoid (e.g. older rows created
  // before the schema default flipped to mitigate). Any prior non-
  // mitigate text is preserved under its own slot.
  await db.vendor.update({
    where: { id: vendor.id, organizationId },
    data: applyMitigationPlanFields({
      plan: finalText,
      currentStrategy:
        typeof vendor.treatmentStrategy === 'string'
          ? vendor.treatmentStrategy
          : 'mitigate',
      currentDescription: vendor.treatmentStrategyDescription ?? null,
      currentMap: vendor.strategyDescriptions,
    }),
  });

  logger.info(
    `Wrote AI-generated treatmentStrategyDescription for vendor: ${vendor.id} (${vendor.name})`,
  );
}

/**
 * Finds a comment author (owner or admin) for the organization
 */
export async function findCommentAuthor(organizationId: string) {
  return await db.member.findFirst({
    where: {
      organizationId,
      OR: [{ role: { contains: 'owner' } }, { role: { contains: 'admin' } }],
      deactivated: false,
    },
    orderBy: [
      { role: 'desc' }, // Prefer owner over admin
      { createdAt: 'asc' }, // Prefer earlier members
    ],
  });
}

/**
 * Creates vendors from extracted data
 */
export async function createVendorsFromData(
  vendorData: VendorData[],
  organizationId: string,
): Promise<{ vendors: any[]; newlyCreatedVendors: VendorForRiskAssessmentTrigger[] }> {
  // Mark all vendors as processing before creation
  vendorData.forEach((_, index) => {
    metadata.set(`vendor_temp_${index}_status`, 'processing');
  });

  // Track which vendors existed before creation
  const existingVendorIds = new Set<string>();

  // Check for existing vendors and create new ones concurrently
  const vendorPromises = vendorData.map(async (vendor, index) => {
    const existingVendor = await db.vendor.findMany({
      where: {
        organizationId,
        name: { contains: vendor.vendor_name },
      },
    });

    if (existingVendor.length > 0) {
      logger.info(`Vendor ${vendor.vendor_name} already exists`);
      // Mark as completed if it already exists
      const existing = existingVendor[0];
      existingVendorIds.add(existing.id);
      metadata.set(`vendor_${existing.id}_status`, 'completed');
      return existing;
    }

    // If vendor has no website, try to find it in GlobalVendors. Only curated
    // or approved rows count: tenants can write rows with any name and URL.
    let websiteToUse = vendor.vendor_website;
    if (!websiteToUse || !websiteToUse.trim()) {
      const globalVendor = await db.globalVendors.findFirst({
        where: {
          company_name: {
            equals: vendor.vendor_name,
            mode: 'insensitive',
          },
          OR: [{ tenantSubmitted: false }, { approved: true }],
        },
        select: { website: true },
      });

      if (globalVendor?.website) {
        logger.info(`Enriched vendor ${vendor.vendor_name} with website from GlobalVendors: ${globalVendor.website}`);
        websiteToUse = globalVendor.website;
      }
    }

    const createdVendor = await db.vendor.create({
      data: {
        name: vendor.vendor_name,
        website: websiteToUse,
        description: vendor.vendor_description,
        category: vendor.category,
        inherentProbability: vendor.inherent_probability,
        inherentImpact: vendor.inherent_impact,
        residualProbability: vendor.residual_probability,
        residualImpact: vendor.residual_impact,
        organizationId,
        // Set to in_progress immediately so UI shows "generating" state
        status: VendorStatus.in_progress,
      },
    });

    logger.info(`Created vendor: ${createdVendor.id} (${createdVendor.name})`);
    return createdVendor;
  });

  const createdVendors = await Promise.all(vendorPromises);

  // Collect newly created vendors AFTER all promises resolve
  // Filter out vendors that existed before (marked as 'completed')
  const newlyCreatedVendors: VendorForRiskAssessmentTrigger[] = createdVendors
    .filter((vendor) => !existingVendorIds.has(vendor.id))
    .map((vendor) => ({
      id: vendor.id,
      name: vendor.name,
      website: vendor.website ?? null,
    }));

  logger.info(`Created ${newlyCreatedVendors.length} new vendors out of ${createdVendors.length} total`, {
    newlyCreated: newlyCreatedVendors.map((v) => v.name),
    existing: createdVendors.filter((v) => existingVendorIds.has(v.id)).map((v) => v.name),
  });

  // Update metadata with all real IDs and mark as created (will be marked as assessing after all are created)
  createdVendors.forEach((vendor) => {
    const status = metadata.get(`vendor_${vendor.id}_status`);
    if (status === 'completed') {
      // Already marked as completed (existing vendor)
      return;
    }
    // New vendor, mark as created
    metadata.set(`vendor_${vendor.id}_status`, 'created');
  });

  // Note: vendorsCompleted is incremented when mitigation is generated, not when created

  return { vendors: createdVendors, newlyCreatedVendors };
}

async function triggerVendorRiskAssessmentsViaApi(params: {
  organizationId: string;
  vendors: VendorForRiskAssessmentTrigger[];
  withResearch: boolean;
}): Promise<void> {
  const { organizationId, vendors, withResearch } = params;
  if (vendors.length === 0) {
    logger.info('No vendors to trigger risk assessments for');
    return;
  }

  const apiBaseUrl =
    process.env.NEXT_PUBLIC_API_URL || process.env.API_BASE_URL || 'http://localhost:3333';
  const token = process.env.SERVICE_TOKEN_TRIGGER;

  // Sanitize vendor websites - only send valid URLs or null
  const sanitizeWebsite = (
    website: string | null | undefined,
    vendorName: string,
  ): string | null => {
    if (!website || website.trim() === '') return null;

    const trimmed = website.trim();
    // If it doesn't have a protocol, try adding https://
    const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

    try {
      const url = new URL(withProtocol);
      return url.toString();
    } catch {
      // Invalid URL, return null
      logger.warn('Invalid vendor website, will skip research', { website, vendorName });
      return null;
    }
  };

  logger.info('Calling vendor risk assessment API endpoint', {
    organizationId,
    vendorCount: vendors.length,
    apiBaseUrl,
    hasToken: !!token,
    endpoint: `${apiBaseUrl}/v1/internal/vendors/risk-assessment/trigger-batch`,
  });

  try {
    const response = await axios.post(
      `${apiBaseUrl}/v1/internal/vendors/risk-assessment/trigger-batch`,
      {
        organizationId,
        withResearch,
        vendors: vendors.map((v) => {
          const sanitized = sanitizeWebsite(v.website, v.name);
          return {
          vendorId: v.id,
          vendorName: v.name,
            // Only include vendorWebsite if it's a valid URL (undefined triggers @IsOptional)
            ...(sanitized && { vendorWebsite: sanitized }),
          };
        }),
      },
      {
        headers: token
          ? {
              'x-service-token': token,
              'x-organization-id': organizationId,
            }
          : undefined,
        timeout: 15_000,
      },
    );
    logger.info(`Successfully triggered vendor risk assessments via API`, {
      organizationId,
      vendorCount: vendors.length,
      responseData: response.data,
    });
  } catch (error) {
    // Don't fail onboarding if the trigger endpoint fails, but log full details
    const errorDetails: Record<string, unknown> = {
      organizationId,
      vendorCount: vendors.length,
      apiBaseUrl,
      hasToken: !!token,
      endpoint: `${apiBaseUrl}/v1/internal/vendors/risk-assessment/trigger-batch`,
    };

    if (axios.isAxiosError(error)) {
      errorDetails.status = error.response?.status;
      errorDetails.statusText = error.response?.statusText;
      errorDetails.responseData = error.response?.data;
      errorDetails.message = error.message;
      errorDetails.code = error.code;
    } else if (error instanceof Error) {
      errorDetails.message = error.message;
      errorDetails.stack = error.stack;
    } else {
      errorDetails.error = String(error);
    }

    logger.error('Failed to trigger vendor risk assessments via API', errorDetails);
    // Don't re-throw - vendor risk assessment failure should not block onboarding
  }
}

/**
 * Triggers research tasks for created vendors
 */
export async function triggerVendorResearch(vendors: any[]): Promise<void> {
  const researchable = vendors.filter((vendor) => {
    const website = (vendor.website ?? '').toString().trim();
    if (!website) {
      logger.info(`Skipping research for vendor ${vendor.name} (no website)`);
      return false;
    }
    try {
      // eslint-disable-next-line no-new
      new URL(website);
      return true;
    } catch {
      logger.warn(`Skipping research for vendor ${vendor.name} (invalid website URL)`, {
        website,
      });
      return false;
    }
  });

  const results = await Promise.allSettled(
    researchable.map(async (vendor) => {
      const website = (vendor.website ?? '').toString().trim();
      const handle = await tasks.trigger<typeof researchVendor>('research-vendor', {
        website,
        scoreContext:
          vendor.id && vendor.organizationId
            ? { vendorId: vendor.id, organizationId: vendor.organizationId }
            : undefined,
      });
      logger.info(`Triggered research for vendor ${vendor.name} with handle ${handle.id}`);
    }),
  );

  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      const vendor = researchable[i];
      logger.error('Failed to trigger vendor research task', {
        vendorId: vendor.id,
        vendorName: vendor.name,
        error: result.reason instanceof Error ? result.reason.message : String(result.reason),
      });
    }
  }
}

/**
 * Creates risk mitigation comments for all vendors
 */
export async function createVendorRiskComments(
  vendors: any[],
  policies: PolicyContext[],
  organizationId: string,
  authorId: string,
): Promise<void> {
  for (const vendor of vendors) {
    await createVendorRiskComment(vendor, policies, organizationId, authorId);
  }
}

/**
 * Creates a risk mitigation comment for a risk.
 *
 * The 5 citations are picked deterministically by `selectMitigationCitations`
 * (controls → tasks → policies → gap fillers). The LLM only produces 5 prose
 * sentences via `generateObject`; the (Control/Task/Policy/gap) suffixes are
 * appended programmatically so they cannot be hallucinated.
 */
export async function createRiskMitigationComment(
  risk: Risk,
  policies: PolicyContext[],
  organizationId: string,
  authorId: string,
): Promise<void> {
  const grounding = await loadRiskGroundingContext(risk.id, organizationId);

  const citations = selectMitigationCitations({
    linkedControls: grounding?.linkedControls.map((c) => ({ code: c.code, name: c.name })) ?? [],
    linkedTasks: grounding?.linkedTasks.map((t) => ({ name: t.title, status: t.status })) ?? [],
    policies: policies.map((p) => ({ name: p.name })),
    gapHint: GAP_HINT_BY_RISK_CATEGORY[risk.category] ?? 'general',
  });

  // The AI mitigation generator always produces a *mitigation* plan, and
  // `applyMitigationPlanFields` below forces the saved strategy to
  // 'mitigate'. Pin the prompt + prose label to 'mitigate' too so the
  // generated text isn't labeled with the row's previous strategy
  // (e.g. "Treatment plan (accept)" stored under strategy=mitigate).
  const PLAN_STRATEGY = 'mitigate';
  const userPrompt = `Risk: ${risk.title}
Description: ${risk.description}
Category: ${risk.category}
Department: ${risk.department ?? 'unspecified'}
Residual: likelihood=${risk.residualLikelihood}, impact=${risk.residualImpact}
Treatment strategy: ${PLAN_STRATEGY}

Citations (write one sentence per item, in order):
${formatCitationsBlock(citations)}`;

  const result = await generateObject({
    model: gateway(ONBOARDING_MODEL),
    system: RISK_MITIGATION_PROMPT,
    prompt: userPrompt,
    schema: sentencesSchema,
  });

  const finalText = combineSentencesWithCitations({
    treatmentStrategy: PLAN_STRATEGY,
    sentences: result.object.sentences,
    citations,
    linkedTotals: {
      controls: grounding?.linkedControls.length ?? 0,
      tasks: grounding?.linkedTasks.length ?? 0,
    },
  });

  // See createVendorRiskMitigationComment — the AI plan is a mitigation
  // plan, so force strategy=mitigate and preserve any prior non-mitigate
  // description under its own slot.
  await db.risk.update({
    where: { id: risk.id, organizationId },
    data: applyMitigationPlanFields({
      plan: finalText,
      currentStrategy: risk.treatmentStrategy,
      currentDescription: risk.treatmentStrategyDescription,
      currentMap: risk.strategyDescriptions,
    }),
  });

  logger.info(
    `Wrote AI-generated treatmentStrategyDescription for risk: ${risk.id} (${risk.title})`,
  );
}

/**
 * Creates risk mitigation comments for all risks provided
 */
export async function createRiskMitigationComments(
  risks: Risk[],
  policies: PolicyContext[],
  organizationId: string,
  authorId: string,
): Promise<void> {
  for (const risk of risks) {
    await createRiskMitigationComment(risk, policies, organizationId, authorId);
  }
}

/**
 * Create risk mitigation comments for risks
 */
export async function createRiskMitigation(
  risks: Risk[],
  policies: PolicyContext[],
  organizationId: string,
): Promise<void> {
  const commentAuthor = await findCommentAuthor(organizationId);

  if (commentAuthor && risks.length > 0) {
    await createRiskMitigationComments(risks, policies, organizationId, commentAuthor.id);
  }
}

/**
 * Extracts risks from context using AI
 */
export async function extractRisksFromContext(
  questionsAndAnswers: ContextItem[],
  organizationName: string,
  existingRisks: { title: string }[],
): Promise<RiskData[]> {
  const { object } = await generateObject({
    model: gateway(ONBOARDING_MODEL),
    schema: jsonSchema({
      type: 'object',
      properties: {
        risks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              risk_name: { type: 'string' },
              risk_description: { type: 'string' },
              risk_treatment_strategy: { type: 'string', enum: Object.values(RiskTreatmentType) },
              risk_treatment_strategy_description: { type: 'string' },
              risk_residual_probability: { type: 'string', enum: Object.values(Likelihood) },
              risk_residual_impact: { type: 'string', enum: Object.values(Impact) },
              category: { type: 'string', enum: Object.values(RiskCategory) },
              department: { type: 'string', enum: Object.values(Departments) },
            },
            required: [
              'risk_name',
              'risk_description',
              'risk_treatment_strategy',
              'risk_treatment_strategy_description',
              'risk_residual_probability',
              'risk_residual_impact',
              'category',
              'department',
            ],
            additionalProperties: false,
          },
        },
      },
      required: ['risks'],
      additionalProperties: false,
    }),
    system: `Create a list of 8-12 risks that are relevant to the organization. Use action-oriented language, assume reviewers understand basic termilology - skip definitions.
          Your mandate is to propose risks that satisfy both ISO 27001:2022 clause 6.1 (risk management) and SOC 2 trust services criteria CC3 and CC4.
          Return the risk name, description, treatment strategy, treatment strategy description, residual probability, residual impact, category, and department.
          
          For the "category" field, you must use ONLY one of these exact values: ${Object.values(RiskCategory).join(', ')}.`,
    prompt: `
          The organization is ${organizationName}.

          Do not propose risks that are already in the database:
          ${existingRisks.map((r) => r.title).join('\n')}

          The questions and answers are:
          ${questionsAndAnswers.map((q) => `${q.question}\n${q.answer}`).join('\n')}
          `,
  });

  return (object as { risks: RiskData[] }).risks;
}

/**
 * Gets existing risks to avoid duplicates
 */
export async function getExistingRisks(organizationId: string) {
  return await db.risk.findMany({
    where: { organizationId },
    select: { title: true, department: true },
  });
}

/**
 * Creates risks from extracted data (AI-generated risks only)
 */
export async function createRisksFromData(
  riskData: RiskData[],
  organizationId: string,
): Promise<Risk[]> {
  // Mark all risks as processing before creation
  riskData.forEach((_, index) => {
    metadata.set(`risk_temp_${index}_status`, 'processing');
  });

  // Create all risks concurrently. Strategy is intentionally NOT taken
  // from the LLM extraction — we always start with mitigate (the
  // workhorse strategy + schema default) so the AI mitigation plan that
  // runs immediately after lands in the correct slot. The user can
  // switch to accept / transfer / avoid manually if needed.
  const createPromises = riskData.map((risk) =>
    db.risk.create({
      data: {
        title: risk.risk_name,
        description: risk.risk_description,
        category: risk.category,
        department: risk.department,
        likelihood: risk.risk_residual_probability,
        impact: risk.risk_residual_impact,
        organizationId,
      },
    }),
  );

  const createdRisks = await Promise.all(createPromises);

  // Update metadata with all real IDs and mark as created (will be marked as assessing after all are created)
  createdRisks.forEach((createdRisk) => {
    metadata.set(`risk_${createdRisk.id}_status`, 'created');
    logger.info(`Created risk: ${createdRisk.id} (${createdRisk.title})`);
  });

  // Note: risksCompleted is incremented when mitigation is generated, not when created

  logger.info(`Created ${riskData.length} risks`);
  return createdRisks;
}

/**
 * Creates risks from combined baseline and AI-generated data
 */
async function createRisksFromDataWithBaseline(
  allRisksToCreate: Array<{
    isBaseline: boolean;
    baselineData: (typeof BASELINE_RISKS)[0] | null;
    riskData: RiskData | null;
  }>,
  organizationId: string,
): Promise<Risk[]> {
  // Mark all risks as processing before creation
  allRisksToCreate.forEach((_, index) => {
    metadata.set(`risk_temp_${index}_status`, 'processing');
  });

  // Create all risks concurrently (baseline + AI-generated)
  const createPromises = allRisksToCreate.map((risk) => {
    if (risk.isBaseline && risk.baselineData) {
      return db.risk.create({
        data: {
          title: risk.baselineData.title,
          description: risk.baselineData.description,
          category: risk.baselineData.category,
          department: risk.baselineData.department,
          status: risk.baselineData.status,
          organizationId,
        },
      });
    } else if (risk.riskData) {
      // Same rationale as createRisksFromData — strategy is fixed to
      // mitigate (schema default) so the AI plan generated right after
      // lands in the correct slot.
      return db.risk.create({
        data: {
          title: risk.riskData.risk_name,
          description: risk.riskData.risk_description,
          category: risk.riskData.category,
          department: risk.riskData.department,
          likelihood: risk.riskData.risk_residual_probability,
          impact: risk.riskData.risk_residual_impact,
          organizationId,
        },
      });
    }
    throw new Error('Invalid risk data');
  });

  const createdRisks = await Promise.all(createPromises);

  // Update metadata with all real IDs and mark as created (will be marked as assessing after all are created)
  createdRisks.forEach((createdRisk) => {
    metadata.set(`risk_${createdRisk.id}_status`, 'created');
    logger.info(`Created risk: ${createdRisk.id} (${createdRisk.title})`);
  });

  // Note: risksCompleted is incremented when mitigation is generated, not when created

  logger.info(`Created ${allRisksToCreate.length} risks (including baseline)`);
  return createdRisks;
}

/**
 * Gets all policies for an organization
 */
export async function getOrganizationPolicies(organizationId: string) {
  return await db.policy.findMany({
    where: { organizationId },
  });
}

/**
 * Triggers policy update tasks
 */
export async function triggerPolicyUpdates(
  organizationId: string,
  questionsAndAnswers: ContextItem[],
  frameworks: FrameworkEditorFramework[],
): Promise<void> {
  const policies = await getOrganizationPolicies(organizationId);

  if (policies.length > 0) {
    // Initialize policy progress tracking in parent metadata
    metadata.set('policiesTotal', policies.length);
    metadata.set('policiesCompleted', 0);
    metadata.set('policiesRemaining', policies.length);
    // Store policy info for tracking individual policies
    metadata.set(
      'policiesInfo',
      policies.map((p) => ({ id: p.id, name: p.name })),
    );

    // Initialize individual policy statuses - all start as 'queued'
    // Each policy gets its own metadata key: policy_{id}_status
    policies.forEach((policy) => {
      metadata.set(`policy_${policy.id}_status`, 'queued');
    });

    await tasks.batchTrigger<typeof updatePolicy>(
      'update-policy',
      policies.map((policy) => ({
        payload: {
          organizationId,
          policyId: policy.id,
          contextHub: questionsAndAnswers.map((c) => `${c.question}\n${c.answer}`).join('\n'),
          frameworks,
        },
        options: { concurrencyKey: organizationId },
      })),
    );
  }
}

// HIGH-LEVEL ORCHESTRATION FUNCTIONS

/**
 * Complete vendor creation workflow
 */
export async function createVendors(
  questionsAndAnswers: ContextItem[],
  organizationId: string,
  vendorData?: VendorData[],
): Promise<any[]> {
  // Extract vendors using AI if not provided
  const vendorsToCreate = vendorData || (await extractVendorsFromContext(questionsAndAnswers));

  // Create vendor records in database
  const { vendors: createdVendors, newlyCreatedVendors } = await createVendorsFromData(
    vendorsToCreate,
    organizationId,
  );

  // Trigger Risk Assessment task items in the API Trigger.dev project (batch, idempotent).
  // We prefer triggering only for newly created vendors, but if for any reason this list is empty
  // (e.g. reruns, existing vendors), we still trigger for all created vendors — the API task is
  // idempotent and will quickly dedupe if the task already exists.
  const vendorsForRiskAssessment =
    newlyCreatedVendors.length > 0
      ? newlyCreatedVendors
      : createdVendors.map((v) => ({
          id: v.id as string,
          name: v.name as string,
          website: (v.website ?? null) as string | null,
        }));

  logger.info('Triggering vendor risk assessments via API', {
    organizationId,
    newlyCreatedCount: newlyCreatedVendors.length,
    totalVendorsCount: createdVendors.length,
    triggeredCount: vendorsForRiskAssessment.length,
  });

  // Fire-and-forget: risk assessments + research are side effects that
  // don't need to block the main onboarding flow.
  void triggerVendorRiskAssessmentsViaApi({
    organizationId,
    vendors: vendorsForRiskAssessment,
    withResearch: false,
  });
  void triggerVendorResearch(createdVendors);

  return createdVendors;
}

/**
 * Create risk mitigation comments for vendors
 */
export async function createVendorRiskMitigation(
  vendors: any[],
  policies: PolicyContext[],
  organizationId: string,
): Promise<void> {
  const commentAuthor = await findCommentAuthor(organizationId);

  if (commentAuthor && vendors.length > 0) {
    await createVendorRiskComments(vendors, policies, organizationId, commentAuthor.id);
  }
}

/**
 * Complete risk creation workflow
 */
export async function createRisks(
  questionsAndAnswers: ContextItem[],
  organizationId: string,
  organizationName: string,
): Promise<Risk[]> {
  // Check if baseline risks need to be created (but don't create them yet)
  const existingRisks = await getExistingRisks(organizationId);
  const baselineRisksToCreate = BASELINE_RISKS.filter(
    (base) => !existingRisks.some((r) => r.title === base.title),
  );

  // Extract risks using AI
  const riskData = await extractRisksFromContext(
    questionsAndAnswers,
    organizationName,
    existingRisks,
  );

  // Combine baseline risks and AI-generated risks for tracking
  const allRisksToCreate = [
    ...baselineRisksToCreate.map((base) => ({
      isBaseline: true,
      baselineData: base,
      riskData: null as RiskData | null,
    })),
    ...riskData.map((risk) => ({
      isBaseline: false,
      baselineData: null as (typeof BASELINE_RISKS)[0] | null,
      riskData: risk,
    })),
  ];

  // Track all risks immediately as "pending" before creation
  if (allRisksToCreate.length > 0) {
    metadata.set('risksTotal', allRisksToCreate.length);
    metadata.set('risksCompleted', 0);
    metadata.set('risksRemaining', allRisksToCreate.length);
    // Use temporary IDs based on index until we have real IDs
    metadata.set(
      'risksInfo',
      allRisksToCreate.map((r, index) => ({
        id: `temp_${index}`,
        name: r.isBaseline ? r.baselineData!.title : r.riskData!.risk_name,
      })),
    );
    // Mark all as pending initially
    allRisksToCreate.forEach((_, index) => {
      metadata.set(`risk_temp_${index}_status`, 'pending');
    });
  }

  // Create all risks together (baseline + AI-generated) in one batch
  const createdRisks = await createRisksFromDataWithBaseline(allRisksToCreate, organizationId);

  // Update tracking with real risk IDs
  if (createdRisks.length > 0) {
    metadata.set(
      'risksInfo',
      createdRisks.map((r) => ({ id: r.id, name: r.title })),
    );
  }

  return createdRisks;
}

/**
 * Update organization policies with context
 */
export async function updateOrganizationPolicies(
  organizationId: string,
  questionsAndAnswers: ContextItem[],
  frameworks: FrameworkEditorFramework[],
): Promise<void> {
  await triggerPolicyUpdates(organizationId, questionsAndAnswers, frameworks);
}
