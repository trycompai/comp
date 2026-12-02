import {
  allowedCredentialHost,
  assertPageOnExpectedOrigin,
  type ActivePage,
  UnexpectedPageOriginError,
} from './browser-expected-origin';

type Stagehand = import('@browserbasehq/stagehand').Stagehand;
type TargetFrame = ReturnType<ActivePage['mainFrame']>;

interface FrameTreeNode {
  frame: { id: string; url: string; securityOrigin?: string };
  childFrames?: FrameTreeNode[];
}

/** A step of Stagehand's deep XPath that enters a child frame. */
const FRAME_STEP = /^i?frame(?:\[\d+\])?$/i;
/** The observe() methods that put a value into the chosen element. */
const ENTRY_METHODS = ['fill', 'type'];
const UNRESOLVED_FRAME = 'a frame that could not be resolved';

/**
 * Splits a deep XPath from observe() into the iframe hops and the selector in
 * the last frame, with the same rule as Stagehand's own resolver. Null for a
 * selector that is not an XPath.
 */
export function splitFrameHops(
  selector: string,
): { hops: string[]; selector: string } | null {
  if (!selector.startsWith('xpath=')) return null;
  let path = selector.slice('xpath='.length).trim();
  if (!path.startsWith('/')) path = `/${path}`;
  const steps = path.match(/\/\/?[^/]+/g) ?? [];
  const hops: string[] = [];
  let current = '';
  for (const step of steps) {
    current += step;
    if (FRAME_STEP.test(step.replace(/^\/+/, '').trim())) {
      hops.push(`xpath=${current}`);
      current = '';
    }
  }
  return current ? { hops, selector: `xpath=${current}` } : null;
}

async function resolveFrame({
  page,
  hops,
}: {
  page: ActivePage;
  hops: string[];
}): Promise<TargetFrame | null> {
  if (hops.length === 0) return page.mainFrame();
  try {
    let locator = page.frameLocator(hops[0]);
    for (const hop of hops.slice(1)) locator = locator.frameLocator(hop);
    return await locator.resolveFrame();
  } catch {
    return null;
  }
}

/** The frame's address and origin as Chrome reports them over CDP, never as
 *  script in the frame reports them. */
async function browserFrameInfo(
  frame: TargetFrame,
): Promise<FrameTreeNode['frame'] | null> {
  try {
    const { frameTree } = await frame.session.send<{
      frameTree: FrameTreeNode;
    }>('Page.getFrameTree');
    const nodes = [frameTree];
    for (const node of nodes) {
      if (node.frame.id === frame.frameId) return node.frame;
      nodes.push(...(node.childFrames ?? []));
    }
  } catch {
    return null;
  }
  return null;
}

function substituteVariables({
  text,
  variables,
}: {
  text: string;
  variables: Record<string, string>;
}): string {
  return Object.entries(variables).reduce(
    (out, [name, value]) => out.split(`%${name}%`).join(value),
    text,
  );
}

/**
 * Types one stored value. observe() picks the element and gets only the
 * variable names. The frame that owns that element must be on the
 * connection's host family by its browser-reported origin, and the value is
 * filled into that element only. On a refusal no value reaches the page.
 */
export async function enterSecretField({
  stagehand,
  expectedOrigin,
  instruction,
  variables,
}: {
  stagehand: Stagehand;
  expectedOrigin: string;
  instruction: string;
  variables: Record<string, string>;
}): Promise<void> {
  const page = await assertPageOnExpectedOrigin({ stagehand, expectedOrigin });
  const [action] = await stagehand.observe(instruction, { variables, page });
  if (!action?.method || !ENTRY_METHODS.includes(action.method)) return;

  const target = splitFrameHops(action.selector);
  const frame = target && (await resolveFrame({ page, hops: target.hops }));
  const info = frame && (await browserFrameInfo(frame));
  const origin = info?.securityOrigin ?? '';
  if (
    !target ||
    !frame ||
    !allowedCredentialHost({ url: origin, expectedOrigin })
  ) {
    throw new UnexpectedPageOriginError({
      expectedOrigin,
      actualUrl: page.url(),
      frameUrl: info?.url ?? UNRESOLVED_FRAME,
    });
  }

  const value = substituteVariables({
    text: action.arguments?.[0] ?? '',
    variables,
  });
  // Same outcome as a failed act(): the sign-in check after the form decides.
  await frame
    .locator(target.selector)
    .fill(value)
    .catch(() => undefined);
}
