import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dir, '..', '..');

interface Rule {
  regex: RegExp;
  negate: boolean;
}

// Docker's .dockerignore semantics (moby/patternmatcher): patterns are relative
// to the context root, `**` spans directories, the last matching rule wins, and
// a rule matching a parent directory also matches everything below it.
function toRegex(pattern: string): RegExp {
  let source = '';
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i] ?? '';
    if (pattern.startsWith('**/', i)) {
      source += '(?:.*/)?';
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      source += '.*';
      i += 1;
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

function loadRules(): Rule[] {
  return readFileSync(join(root, '.dockerignore'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => {
      const negate = line.startsWith('!');
      const pattern = (negate ? line.slice(1) : line).replace(/^\/+/, '').replace(/\/+$/, '');
      return { regex: toRegex(pattern), negate };
    });
}

function isExcluded(params: { rules: Rule[]; path: string }): boolean {
  const parts = params.path.split('/');
  const candidates = parts.map((_, index) => parts.slice(0, index + 1).join('/'));
  let excluded = false;
  for (const rule of params.rules) {
    if (candidates.some((candidate) => rule.regex.test(candidate))) excluded = !rule.negate;
  }
  return excluded;
}

describe('.dockerignore keeps env files out of the build context', () => {
  const rules = loadRules();

  test.each([
    '.env',
    'apps/app/.env',
    'apps/portal/.env',
    'packages/db/.env',
    'apps/app/.env.production',
    'apps/api/.env.local',
  ])('excludes %p', (path) => {
    expect(isExcluded({ rules, path })).toBe(true);
  });

  test.each([
    'apps/app/.env.example',
    'apps/app/.env.test.local.example',
    'packages/db/.env.example',
    'apps/app/package.json',
    'packages/db/prisma/schema.prisma',
  ])('keeps %p', (path) => {
    expect(isExcluded({ rules, path })).toBe(false);
  });
});

describe('Dockerfile keeps env files out of the app and portal images', () => {
  const dockerfile = readFileSync(join(root, 'Dockerfile'), 'utf8');

  function buildStep(app: string): string {
    const lines = dockerfile.split('\n');
    const start = lines.findIndex((line) =>
      line.startsWith(`RUN --mount=type=secret,id=${app}_env,required=false`),
    );
    expect(start).toBeGreaterThan(-1);
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      body.push(line.replace(/\\$/, ''));
      if (!line.endsWith('\\')) break;
    }
    return body.join('\n');
  }

  function runBuildStep(params: { app: string; buildExit: number }) {
    const dir = mkdtempSync(join(tmpdir(), 'b8-docker-'));
    const appDir = join(dir, 'apps', params.app);
    mkdirSync(appDir, { recursive: true });
    const secret = join(dir, 'secret.env');
    writeFileSync(
      secret,
      'DATABASE_URL=postgres://user:B8_SENTINEL@db/comp\nNEXT_PUBLIC_LABEL=Hello World\nNEXT_PUBLIC_QUOTED="a $b"\n',
    );
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    // Stands in for `bun run build:docker`: records the env file the build saw
    // and leaves env files in the standalone output, as next build does.
    writeFileSync(
      join(bin, 'bun'),
      [
        '#!/bin/sh',
        'cp .env.production.local ../../seen.env',
        'mkdir -p .next/standalone/apps/x',
        'echo SECRET=B8_SENTINEL > .next/standalone/apps/x/.env',
        'echo SECRET=B8_SENTINEL > .next/standalone/.env.production.local',
        'touch .next/standalone/.env.example',
        `exit ${params.buildExit}`,
      ].join('\n'),
      { mode: 0o755 },
    );
    const script = buildStep(params.app).replaceAll(`/run/secrets/${params.app}_env`, secret);
    const result = spawnSync('sh', ['-c', script], {
      cwd: dir,
      env: { PATH: `${bin}:${process.env.PATH}` },
      encoding: 'utf8',
    });
    const leftovers = spawnSync('find', ['.', '-name', '.env*', '!', '-name', '*.example'], {
      cwd: appDir,
      encoding: 'utf8',
    }).stdout.trim();
    const seen = readFileSync(join(dir, 'seen.env'), 'utf8');
    rmSync(dir, { recursive: true, force: true });
    return { status: result.status, leftovers, seen };
  }

  test.each(['app', 'portal'])(
    '%s build sees only NEXT_PUBLIC_* lines verbatim and leaves no env file',
    (app) => {
      const { status, leftovers, seen } = runBuildStep({ app, buildExit: 0 });
      expect(status).toBe(0);
      expect(seen).toBe('NEXT_PUBLIC_LABEL=Hello World\nNEXT_PUBLIC_QUOTED="a $b"\n');
      expect(leftovers).toBe('');
    },
  );

  test.each(['app', 'portal'])('%s build failure still fails the step and cleans up', (app) => {
    const { status, leftovers } = runBuildStep({ app, buildExit: 3 });
    expect(status).toBe(3);
    expect(leftovers).toBe('');
  });

  test('never copies an env file explicitly', () => {
    expect(dockerfile).not.toMatch(/^\s*COPY[^\n]*\.env/m);
  });
});
