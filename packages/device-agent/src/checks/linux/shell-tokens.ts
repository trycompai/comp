import type { ValueOf } from '../../shared/types';

export const SHELL_OPERATOR = {
  OR: '||',
} as const;

export type ShellOperator = ValueOf<typeof SHELL_OPERATOR>;

const SHELL_QUOTE = {
  SINGLE: "'",
  DOUBLE: '"',
} as const;

type ShellQuote = ValueOf<typeof SHELL_QUOTE>;

export interface TokenizeResult {
  tokens: string[];
  unclosedQuote: boolean;
}

export interface ShellSegment {
  operator: ShellOperator | null;
  tokens: string[];
}

export interface SplitSegmentsResult {
  segments: ShellSegment[];
  unsupportedSyntax: boolean;
}

const DOUBLE_QUOTE_ESCAPABLE = '"\\$`\n';
const UNSUPPORTED_SHELL_CHARS = new Set(['|', ';', '\n', '\r', '`', '(', ')']);
const STANDALONE_REDIRECTION = /^(?:\d+)?(?:>>?|<<?|&>>?|>&|<&)$/;
const ATTACHED_REDIRECTION = /^(?:\d+)?(?:>>?|&>>?|>&|<&).+/;

export function stripShellRedirections(tokens: string[]): string[] {
  const cleaned: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (STANDALONE_REDIRECTION.test(token)) {
      i++;
      continue;
    }

    if (ATTACHED_REDIRECTION.test(token)) continue;

    cleaned.push(token);
  }
  return cleaned;
}

function isCommandSubstitution({ ch, next }: { ch: string; next: string | undefined }): boolean {
  return ch === '`' || (ch === '$' && next === '(');
}

function isUnsupportedShellSyntax({
  ch,
  next,
  previous,
}: {
  ch: string;
  next: string | undefined;
  previous: string;
}): boolean {
  if (UNSUPPORTED_SHELL_CHARS.has(ch) || isCommandSubstitution({ ch, next })) {
    return true;
  }

  const isRedirectionAmp = ch === '&' && (previous === '>' || previous === '<' || next === '>');
  return ch === '&' && !isRedirectionAmp;
}

function parseSegment({
  chunk,
  operator,
}: {
  chunk: string;
  operator: ShellSegment['operator'];
}): ShellSegment | null {
  const { tokens, unclosedQuote } = tokenizeShellWords({ input: chunk, stripComments: false });
  if (unclosedQuote || tokens.length === 0) return null;

  return { operator, tokens };
}

export function tokenizeShellWords({
  input,
  stripComments = true,
}: {
  input: string;
  stripComments?: boolean;
}): TokenizeResult {
  const tokens: string[] = [];
  let current = '';
  let inToken = false;
  let quote: ShellQuote | null = null;
  let cursor = 0;

  while (cursor < input.length) {
    const ch = input[cursor];
    const next = input[cursor + 1];

    if (quote === SHELL_QUOTE.SINGLE) {
      if (ch === SHELL_QUOTE.SINGLE) {
        quote = null;
      } else {
        current += ch;
      }
      cursor++;
      continue;
    }

    if (quote === SHELL_QUOTE.DOUBLE) {
      if (ch === SHELL_QUOTE.DOUBLE) {
        quote = null;
        cursor++;
        continue;
      }

      if (ch === '\\' && next !== undefined && DOUBLE_QUOTE_ESCAPABLE.includes(next)) {
        if (next !== '\n') current += next;
        cursor += 2;
        continue;
      }

      current += ch;
      cursor++;
      continue;
    }

    if (stripComments && ch === '#' && !inToken) break;

    if (ch === '\\' && next !== undefined) {
      if (next !== '\n') {
        current += next;
        inToken = true;
      }
      cursor += 2;
      continue;
    }

    if (ch === SHELL_QUOTE.SINGLE || ch === SHELL_QUOTE.DOUBLE) {
      quote = ch;
      inToken = true;
      cursor++;
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = '';
        inToken = false;
      }
      cursor++;
      continue;
    }

    current += ch;
    inToken = true;
    cursor++;
  }

  if (quote !== null) {
    return { tokens: [], unclosedQuote: true };
  }

  if (inToken) {
    tokens.push(current);
  }

  return { tokens, unclosedQuote: false };
}

export function splitConservativeShellCommand(command: string): SplitSegmentsResult {
  const segments: ShellSegment[] = [];
  let pendingOp: ShellSegment['operator'] = null;
  let chunk = '';
  let quote: ShellQuote | null = null;
  let atWordStart = true;
  let cursor = 0;

  while (cursor < command.length) {
    const ch = command[cursor];
    const next = command[cursor + 1];

    if (quote === SHELL_QUOTE.SINGLE) {
      chunk += ch;
      if (ch === SHELL_QUOTE.SINGLE) quote = null;
      atWordStart = false;
      cursor++;
      continue;
    }

    if (quote === SHELL_QUOTE.DOUBLE) {
      if (isCommandSubstitution({ ch, next })) {
        return { segments: [], unsupportedSyntax: true };
      }

      if (ch === '\\' && next !== undefined) {
        chunk += ch + next;
        cursor += 2;
      } else {
        chunk += ch;
        if (ch === SHELL_QUOTE.DOUBLE) quote = null;
        cursor++;
      }
      atWordStart = false;
      continue;
    }

    if (ch === '#' && atWordStart) break;

    if (ch === '\\' && next !== undefined) {
      chunk += ch + next;
      atWordStart = false;
      cursor += 2;
      continue;
    }

    if (ch === SHELL_QUOTE.SINGLE || ch === SHELL_QUOTE.DOUBLE) {
      quote = ch;
      chunk += ch;
      atWordStart = false;
      cursor++;
      continue;
    }

    if (ch === '|' && next === '|') {
      const segment = parseSegment({ chunk, operator: pendingOp });
      if (!segment) return { segments: [], unsupportedSyntax: true };

      segments.push(segment);
      chunk = '';
      pendingOp = SHELL_OPERATOR.OR;
      atWordStart = true;
      cursor += 2;
      continue;
    }

    const previous = cursor > 0 ? command[cursor - 1] : '';
    if (isUnsupportedShellSyntax({ ch, next, previous })) {
      return { segments: [], unsupportedSyntax: true };
    }

    chunk += ch;
    atWordStart = /\s/.test(ch);
    cursor++;
  }

  if (quote !== null) {
    return { segments: [], unsupportedSyntax: true };
  }

  if (chunk.trim()) {
    const finalSegment = parseSegment({ chunk, operator: pendingOp });
    if (!finalSegment) return { segments: [], unsupportedSyntax: true };

    segments.push(finalSegment);
    return { segments, unsupportedSyntax: false };
  }

  if (pendingOp !== null) {
    return { segments: [], unsupportedSyntax: true };
  }

  return { segments, unsupportedSyntax: false };
}
