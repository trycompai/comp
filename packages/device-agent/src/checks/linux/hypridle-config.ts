import type { IdleListener, ParsedIdleConfig } from './idle-evaluation';

const MAX_EXPANDED_VALUE_LENGTH = 4096;
const HYPRLANG_DIRECTIVE = /^#\s*hyprlang\s+(if|endif)\b/i;
const VARIABLE_NAME = /^\$[A-Za-z0-9_-]+$/;
const DECIMAL_INTEGER = /^\d+$/;
const SECTION_NAME = /^[A-Za-z0-9_-]+$/;
const BLOCK_HEADER = /^([A-Za-z0-9_-]+)\s*\{(.*)$/;

type SectionKind = 'general' | 'listener' | 'other';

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
  return {
    variables: new Map(),
    listeners: [],
    lockCmd: null,
    hasConditionalLock: false,
  };
}

function getSectionKind(name: string): SectionKind {
  if (name === 'general') return 'general';
  if (name === 'listener') return 'listener';
  return 'other';
}

function parseAssignment(line: string): { key: string; rawValue: string } | null {
  const eqIdx = line.indexOf('=');
  if (eqIdx <= 0) return null;
  return {
    key: line.slice(0, eqIdx).trim(),
    rawValue: line.slice(eqIdx + 1).trim(),
  };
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
  if (variables.size === 0 || !value.includes('$')) {
    return value;
  }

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
    if (key === 'general:lock_cmd') state.hasConditionalLock = true;
    return;
  }
  if (key === 'source' && value) {
    onSource?.(value);
    return;
  }
  if (VARIABLE_NAME.test(key)) {
    state.variables.set(key, value);
    return;
  }
  if (key === 'general:lock_cmd') {
    state.lockCmd = value;
  }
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
  if (key === 'timeout') {
    const parsed = DECIMAL_INTEGER.test(value) ? Number(value) : NaN;
    if (Number.isSafeInteger(parsed)) listener.timeout = parsed;
    return;
  }
  if (key === 'on-timeout') {
    listener.onTimeout = value;
    return;
  }
  if (key === 'condition_cmd' && value.trim()) {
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
    if (kind === 'listener' && sectionStack.length === 1) {
      currentListener = { conditional: conditionalDepth > 0 };
    }
  };

  const exitSection = () => {
    const popped = sectionStack.pop();
    if (popped === 'listener' && sectionStack.length === 0) {
      finalizeListener({ listener: currentListener, state });
      currentListener = null;
    }
  };

  const applyLineAssignment = (line: string) => {
    const assignment = parseAssignment(line);
    if (!assignment) return;

    const value = expandVariables({ value: assignment.rawValue, variables: state.variables });

    if (sectionStack.length === 0) {
      applyRootAssignment({
        key: assignment.key,
        value,
        conditionalDepth,
        state,
        onSource,
      });
      return;
    }

    if (sectionStack.length !== 1) return;
    const section = sectionStack[0];

    if (section === 'general' && assignment.key === 'lock_cmd') {
      if (conditionalDepth > 0) state.hasConditionalLock = true;
      else state.lockCmd = value;
      return;
    }

    if (section === 'listener' && currentListener) {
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
