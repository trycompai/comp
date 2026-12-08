import { limitAiRequest } from '@/lib/ai-rate-limit';
import { authorizeAiRequest } from '@/lib/ai-route-access';
import { anthropic } from '@ai-sdk/anthropic';
import { db } from '@db/server';
import { generateText } from 'ai';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { sanitizeMarkdown } from '../../../../(app)/[orgId]/policies/[policyId]/editor/lib/policy-markdown';

export const maxDuration = 30;

// A selection can span a whole policy, so the text cap is generous.
const MAX_SECTION_CHARS = 100_000;
const MAX_FEEDBACK_CHARS = 4_000;

const RequestSchema = z.object({
  sectionText: z.string().min(1).max(MAX_SECTION_CHARS),
  feedback: z.string().min(1).max(MAX_FEEDBACK_CHARS),
});

/**
 * Standalone API for editing a specific section of a policy suggestion.
 * This is NOT part of the main chat — it's a focused, single-turn call
 * that takes a section's current proposed text + user feedback and returns
 * only the updated section text.
 */
export async function POST(req: Request, { params }: { params: Promise<{ policyId: string }> }) {
  try {
    const { policyId } = await params;
    const access = await authorizeAiRequest({ resource: 'policy', action: 'update' });
    if (!access.ok) {
      const error = access.status === 401 ? 'Unauthorized' : 'Forbidden';
      return NextResponse.json({ error }, { status: access.status });
    }

    const policy = await db.policy.findFirst({
      where: { id: policyId, organizationId: access.organizationId },
      select: { id: true },
    });
    if (!policy) {
      return NextResponse.json({ error: 'Policy not found' }, { status: 404 });
    }

    const parsed = RequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'sectionText and feedback are required and must not be too long' },
        { status: 400 },
      );
    }
    const { sectionText, feedback } = parsed.data;

    const { success } = await limitAiRequest({ route: 'edit-section', userId: access.userId });
    if (!success) {
      return NextResponse.json({ error: 'Too many requests' }, { status: 429 });
    }

    const result = await generateText({
      model: anthropic('claude-sonnet-4-6'),
      // A single section is small; cap output so a runaway generation can't hang
      // the 30s request, and so we get a clean stop rather than a truncated edit.
      maxOutputTokens: 4000,
      system: `You are a GRC policy editor. You will receive text from a policy and feedback on how to change it. Return ONLY the updated text. Rules:
- Do not include explanations, preamble, or commentary — just the updated text.
- If the input is a plain sentence or paragraph, return a plain sentence or paragraph. Do NOT add markdown formatting (no ##, no **, no -) unless the input already uses it.
- If the input includes markdown headings (##) or bullet lists (- ), preserve that structure.
- Match the tone and style of the input.`,
      prompt: `Text to edit:\n${sectionText}\n\nInstruction: ${feedback}`,
    });

    return NextResponse.json({ updatedText: sanitizeMarkdown(result.text).trim() });
  } catch (error) {
    console.error('Edit section error:', error);
    return NextResponse.json({ error: 'Failed to edit section' }, { status: 500 });
  }
}
