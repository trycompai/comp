import { existsSync, globSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  createHypridleParseState,
  parseHypridleContent,
  type HypridleParseState,
} from './hypridle-config';
import type { ParsedIdleConfig } from './idle-evaluation';
import { expandHomePath, readBoundedRegularFile } from './proc-utils';

const MAX_SOURCE_DEPTH = 5;
const MAX_SOURCE_FILES = 20;

export interface ResolvedConfigPath {
  configPath: string | null;
  explicit: boolean;
}

export interface LoadedHypridleConfig {
  config: ParsedIdleConfig;
  latestMtimeMs: number;
  sourceFiles: string[];
}

interface SourceTraversalContext {
  env: NodeJS.ProcessEnv;
  state: HypridleParseState;
  visitedRealPaths: Set<string>;
  sourceFiles: string[];
  latestMtimeMs: number;
}

// hyprwm/hypridle only accepts two-token -c/--config flags, not --config=PATH.
export function extractHypridleConfigArg(cmdline: string[]): string | null {
  for (let i = 1; i < cmdline.length; i++) {
    const arg = cmdline[i];
    if (arg === '-c' || arg === '--config') {
      const value = cmdline[i + 1]?.trim();
      return value || null;
    }
  }
  return null;
}

export function resolveHypridleConfigPath({
  cmdline,
  env = process.env,
  cwd,
}: {
  cmdline: string[];
  env?: NodeJS.ProcessEnv;
  cwd?: string | null;
}): ResolvedConfigPath {
  const explicitArg = extractHypridleConfigArg(cmdline);
  if (explicitArg) {
    return {
      configPath: expandHomePath({ filePath: explicitArg, env, cwd }),
      explicit: true,
    };
  }

  const home = env.HOME?.trim() || homedir();
  const xdgConfigDirs = env.XDG_CONFIG_DIRS?.trim()
    ? env.XDG_CONFIG_DIRS.trim().split(':').filter(Boolean)
    : [];
  const configRoots = [
    env.XDG_CONFIG_HOME?.trim(),
    path.join(home, '.config'),
    ...xdgConfigDirs,
    '/etc/xdg',
  ].filter((root): root is string => Boolean(root));

  const candidates = [
    ...new Set(configRoots.map((root) => path.join(root, 'hypr', 'hypridle.conf'))),
  ];
  const found = candidates.find(existsSync) ?? null;

  return { configPath: found, explicit: false };
}

function resolveSourceMatches({
  pattern,
  baseDir,
  env,
}: {
  pattern: string;
  baseDir: string;
  env: NodeJS.ProcessEnv;
}): string[] {
  const expanded = expandHomePath({ filePath: pattern, env, cwd: baseDir });
  try {
    return globSync(expanded).sort();
  } catch {
    return existsSync(expanded) ? [expanded] : [];
  }
}

function parseFileWithSources({
  content,
  baseDir,
  depth,
  context,
}: {
  content: string;
  baseDir: string;
  depth: number;
  context: SourceTraversalContext;
}): void {
  parseHypridleContent({
    content,
    state: context.state,
    onSource: (pattern) => loadSourceMatches({ context, pattern, baseDir, depth }),
  });
}

function loadSourceMatches({
  context,
  pattern,
  baseDir,
  depth,
}: {
  context: SourceTraversalContext;
  pattern: string;
  baseDir: string;
  depth: number;
}): void {
  if (depth >= MAX_SOURCE_DEPTH || context.sourceFiles.length >= MAX_SOURCE_FILES) return;

  const matchedPaths = resolveSourceMatches({ pattern, baseDir, env: context.env });

  for (const filePath of matchedPaths) {
    if (context.sourceFiles.length >= MAX_SOURCE_FILES) break;

    try {
      const real = realpathSync(filePath);
      if (context.visitedRealPaths.has(real)) continue;

      context.visitedRealPaths.add(real);

      const { content, mtimeMs } = readBoundedRegularFile({ filePath: real });
      context.sourceFiles.push(real);
      context.latestMtimeMs = Math.max(context.latestMtimeMs, mtimeMs);

      parseFileWithSources({
        content,
        baseDir: path.dirname(real),
        depth: depth + 1,
        context,
      });
    } catch {}
  }
}

export function loadHypridleConfig({
  configPath,
  env = process.env,
}: {
  configPath: string;
  env?: NodeJS.ProcessEnv;
}): LoadedHypridleConfig {
  const real = realpathSync(configPath);
  const { content, mtimeMs } = readBoundedRegularFile({ filePath: real });
  const context: SourceTraversalContext = {
    env,
    state: createHypridleParseState(),
    visitedRealPaths: new Set([real]),
    sourceFiles: [real],
    latestMtimeMs: mtimeMs,
  };

  parseFileWithSources({
    content,
    baseDir: path.dirname(real),
    depth: 0,
    context,
  });

  return {
    config: {
      lockCmd: context.state.lockCmd,
      listeners: context.state.listeners,
      hasConditionalLock: context.state.hasConditionalLock,
    },
    latestMtimeMs: context.latestMtimeMs,
    sourceFiles: context.sourceFiles,
  };
}
