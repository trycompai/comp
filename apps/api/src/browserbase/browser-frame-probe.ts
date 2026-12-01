/** What one frame reports about itself before a stored secret is typed. */
export interface FrameRead {
  href: string;
  /** `location.origin`: `about:blank` and `srcdoc` frames inherit their
   *  creator's; a sandboxed frame reports `null`. */
  origin: string;
  /** The frame, or a frame inside it, holds keyboard focus. */
  focused: boolean;
  /** The frame shows a field that accepts typed text, shadow roots included. */
  field: boolean;
}

/**
 * Runs inside a frame. A field counts whatever its type or label says, because
 * act() picks a field by description and a sign-in field can be declared as
 * plain text or sit inside a shadow root. Stagehand's piercer also exposes
 * closed shadow roots.
 */
export const FRAME_PROBE = `(() => {
  const closedRoot = (host) => {
    try { return window.__stagehandV3__?.getClosedRoot?.(host); }
    catch { return null; }
  };
  const parent = (node) => node.assignedSlot || node.parentElement || node.getRootNode().host || null;
  const visible = (node) => {
    if (!node.isConnected) return false;
    const style = getComputedStyle(node);
    if (style.display === 'none' || ['hidden', 'collapse'].includes(style.visibility)) return false;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0 || node.getClientRects().length === 0) return false;
    for (let ancestor = node; ancestor; ancestor = parent(ancestor)) {
      if (parseFloat(getComputedStyle(ancestor).opacity || '1') === 0) return false;
    }
    return true;
  };
  const roots = [document];
  for (const root of roots) {
    for (const element of root.querySelectorAll('*')) {
      const shadow = element.shadowRoot || closedRoot(element);
      if (shadow) roots.push(shadow);
    }
  }
  const nonText = ['hidden', 'checkbox', 'radio', 'submit', 'button', 'image', 'file', 'range', 'color', 'reset'];
  const takesText = (node) => {
    if (!visible(node) || node.disabled || node.readOnly) return false;
    if (!['input', 'textarea'].includes(node.localName)) return node.isContentEditable;
    return !nonText.includes((node.getAttribute('type') || 'text').toLowerCase());
  };
  const field = roots.some((root) =>
    Array.from(root.querySelectorAll('input, textarea, [contenteditable]')).some(takesText));
  return { href: location.href, origin: location.origin, focused: document.hasFocus(), field };
})()`;

export function isFrameRead(value: unknown): value is FrameRead {
  if (typeof value !== 'object' || value === null) return false;
  const read = value as Record<string, unknown>;
  return (
    typeof read.href === 'string' &&
    typeof read.origin === 'string' &&
    typeof read.focused === 'boolean' &&
    typeof read.field === 'boolean'
  );
}

interface FrameTreeNode {
  frame: { id: string };
  childFrames?: FrameTreeNode[];
}

interface SessionFrame {
  frameId: string;
  session: { send<R = unknown>(method: string): Promise<R> };
}

/**
 * The frames to read before a secret is typed. Stagehand can keep listing a
 * child frame of an earlier document after the page navigates, and such a
 * frame can never be read, so each CDP session reports the frames it still
 * has. A frame whose session cannot report stays in the list.
 */
export async function attachedFrames<F extends SessionFrame>(
  frames: F[],
): Promise<F[]> {
  const attached = new Set<string>();
  const unknownSessions = new Set<SessionFrame['session']>();
  for (const session of new Set(frames.map((frame) => frame.session))) {
    try {
      const { frameTree } = await session.send<{ frameTree: FrameTreeNode }>(
        'Page.getFrameTree',
      );
      const add = (node: FrameTreeNode) => {
        attached.add(node.frame.id);
        node.childFrames?.forEach(add);
      };
      add(frameTree);
    } catch {
      unknownSessions.add(session);
    }
  }
  return frames.filter(
    (frame) =>
      attached.has(frame.frameId) || unknownSessions.has(frame.session),
  );
}
