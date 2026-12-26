import type { ValueOf } from '../../shared/types';
import type { IdleListener, ParsedIdleConfig } from './idle-evaluation';

const MAX_EXPANDED_VALUE_LENGTH = 4096;
const HYPRLANG_DIRECTIVE = /^#\s*hyprlang\s+(if|endif)\b/i;
const VARIABLE_NAME = /^\$[A-Za-z0-9_-]+$/;
const DECIMAL_INTEGER = /^\d+$/;
const SECTION_NAME = /^[A-Za-z0-9_-]+$/;
const BLOCK_HEADER = /^([A-Za-z0-9_-]+)\s*\{(.*)$/;

const HYPRIDLE_SECTION = {
  GENERAL: 'general',
  LISTENER: 'listener',
  OTHER: 'other',
} as const;

type SectionKind = ValueOf<typeof HYPRIDLE_SECTION>;

const NAMED_SECTIONS: Record<string, SectionKind> = {
  [HYPRIDLE_SECTION.GENERAL]: HYPRIDLE_SECTION.GENERAL,
  [HYPRIDLE_SECTION.LISTENER]: HYPRIDLE_SECTION.LISTENER,
};

const HYPRIDLE_KEY = {
  SOURCE: 'source',
  GENERAL_LOCK_CMD: 'general:lock_cmd',
  LOCK_CMD: 'lock_cmd',
  TIMEOUT: 'timeout',
  ON_TIMEOUT: 'on-timeout',
  CONDITION_CMD: 'condition_cmd',
} as const;

interface DraftListener {
  timeout?: number;
  onTimeout?: string;
  conditional: boolean;
}

export interface HypridleParseState {
  variables: Map<string, string>;
  listeners: IdleListener[];
  lockCmd: string | null;
  hasConditionalLock: boolean;
}

export function createHypridleParseState(): HypridleParseState {
  return { variables: new Map(), listeners: [], lockCmd: null, hasConditionalLock: false };
}

function getSectionKind(name: string): SectionKind {
  return NAMED_SECTIONS[name] ?? HYPRIDLE_SECTION.OTHER;
}

function parseAssignment(line: string): { key: string; rawValue: string } | null {
  const eqIdx = line.indexOf('=');
  if (eqIdx <= 0) return null;

  return { key: line.slice(0, eqIdx).trim(), rawValue: line.slice(eqIdx + 1).trim() };
}

// Hyprlang treats ## as an escaped literal #.
function stripHyprlangComment(line: string): string {
  let result = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] !== '#') {
      result += line[i];
      continue;
    }

    if (line[i + 1] === '#') {
      result += '#';
      i++;
      continue;
    }

    break;
  }
  return result.trim();
}

function expandVariables({
  value,
  variables,
}: {
  value: string;
  variables: Map<string, string>;
}): string {
  if (variables.size === 0 || !value.includes('$')) return value;

  const sortedNames = [...variables.keys()].sort((a, b) => b.length - a.length);
  let expanded = value;
  for (const name of sortedNames) {
    const replacement = variables.get(name);
    if (replacement === undefined || !expanded.includes(name)) continue;

    expanded = expanded.replaceAll(name, replacement);
    if (expanded.length > MAX_EXPANDED_VALUE_LENGTH) {
      return expanded.slice(0, MAX_EXPANDED_VALUE_LENGTH);
    }
  }
  return expanded;
}

function updateConditionalDepth({ line, depth }: { line: string; depth: number }): number | null {
  const match = HYPRLANG_DIRECTIVE.exec(line);
  if (!match) return null;

  if (match[1].toLowerCase() === 'if') return depth + 1;

  return Math.max(0, depth - 1);
}

function applyRootAssignment({
  key,
  value,
  conditionalDepth,
  state,
  onSource,
}: {
  key: string;
  value: string;
  conditionalDepth: number;
  state: HypridleParseState;
  onSource?: (pattern: string) => void;
}): void {
  if (conditionalDepth > 0) {
    if (key === HYPRIDLE_KEY.GENERAL_LOCK_CMD) state.hasConditionalLock = true;
    return;
  }

  if (key === HYPRIDLE_KEY.SOURCE && value) {
    onSource?.(value);
    return;
  }

  if (VARIABLE_NAME.test(key)) {
    state.variables.set(key, value);
    return;
  }

  if (key === HYPRIDLE_KEY.GENERAL_LOCK_CMD) state.lockCmd = value;
}

function applyListenerAssignment({
  listener,
  key,
  value,
}: {
  listener: DraftListener;
  key: string;
  value: string;
}): void {
  if (key === HYPRIDLE_KEY.TIMEOUT) {
    const parsed = DECIMAL_INTEGER.test(value) ? Number(value) : NaN;
    if (Number.isSafeInteger(parsed)) listener.timeout = parsed;
    return;
  }

  if (key === HYPRIDLE_KEY.ON_TIMEOUT) {
    listener.onTimeout = value;
    return;
  }

  if (key === HYPRIDLE_KEY.CONDITION_CMD && value.trim()) {
    listener.conditional = true;
  }
}

function finalizeListener({
  listener,
  state,
}: {
  listener: DraftListener | null;
  state: HypridleParseState;
}): void {
  if (!listener || listener.timeout === undefined || !listener.onTimeout) return;

  state.listeners.push({
    timeout: listener.timeout,
    onTimeout: listener.onTimeout,
    conditional: listener.conditional,
  });
}

export function parseHypridleContent({
  content,
  state,
  onSource,
}: {
  content: string;
  state: HypridleParseState;
  onSource?: (pattern: string) => void;
}): void {
  const sectionStack: SectionKind[] = [];
  let pendingSection: SectionKind | null = null;
  let conditionalDepth = 0;
  let currentListener: DraftListener | null = null;

  const enterSection = (kind: SectionKind) => {
    sectionStack.push(kind);
    if (kind === HYPRIDLE_SECTION.LISTENER && sectionStack.length === 1) {
      currentListener = { conditional: conditionalDepth > 0 };
    }
  };

  const exitSection = () => {
    const popped = sectionStack.pop();
    if (popped === HYPRIDLE_SECTION.LISTENER && sectionStack.length === 0) {
      finalizeListener({ listener: currentListener, state });
      currentListener = null;
    }
  };

  const applyLineAssignment = (line: string) => {
    const assignment = parseAssignment(line);
    if (!assignment) return;

    const value = expandVariables({ value: assignment.rawValue, variables: state.variables });

    if (sectionStack.length === 0) {
      applyRootAssignment({ key: assignment.key, value, conditionalDepth, state, onSource });
      return;
    }

    if (sectionStack.length !== 1) return;

    const section = sectionStack[0];
    if (section === HYPRIDLE_SECTION.GENERAL && assignment.key === HYPRIDLE_KEY.LOCK_CMD) {
      if (conditionalDepth > 0) state.hasConditionalLock = true;
      else state.lockCmd = value;
      return;
    }

    if (section === HYPRIDLE_SECTION.LISTENER && currentListener) {
      applyListenerAssignment({ listener: currentListener, key: assignment.key, value });
    }
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const nextDepth = updateConditionalDepth({ line: rawLine.trim(), depth: conditionalDepth });
    if (nextDepth !== null) {
      conditionalDepth = nextDepth;
      continue;
    }

    const line = stripHyprlangComment(rawLine);
    if (!line) continue;

    if (line === '{' && pendingSection) {
      enterSection(pendingSection);
      pendingSection = null;
      continue;
    }

    if (line === '}') {
      pendingSection = null;
      exitSection();
      continue;
    }

    const blockHeader = BLOCK_HEADER.exec(line);
    if (blockHeader) {
      pendingSection = null;
      enterSection(getSectionKind(blockHeader[1]));

      const rest = blockHeader[2].trim();
      const closedInline = rest.endsWith('}');
      const body = closedInline ? rest.slice(0, -1).trim() : rest;
      if (body) applyLineAssignment(body);
      if (closedInline) exitSection();
      continue;
    }

    if (SECTION_NAME.test(line)) {
      pendingSection = getSectionKind(line);
      continue;
    }

    pendingSection = null;
    applyLineAssignment(line);
  }
}

export function parseHypridleConfig(content: string): ParsedIdleConfig {
  const state = createHypridleParseState();
  parseHypridleContent({ content, state });
  return {
    lockCmd: state.lockCmd,
    listeners: state.listeners,
    hasConditionalLock: state.hasConditionalLock,
  };
}
