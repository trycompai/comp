import { describe, expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { pathToFunc } from '../src/lib/url.js';

const sourceDirectory = fileURLToPath(new URL('../src/', import.meta.url));
const template = '/v1/policies/{id}/controls/{controlId}';

function pathnameOf(path: string): string {
  return new URL(path, 'http://127.0.0.1/').pathname;
}

describe('pathToFunc', () => {
  test.each(['..', '.', ''])('refuses %p in percent mode', (id) => {
    const build = pathToFunc(template, { charEncoding: 'percent' });
    expect(() => build({ id, controlId: 'ctl_1' })).toThrow(/Parameter 'id'/);
  });

  test.each(['..', '.', '', '%2e', '.%2E', '%2E%2e'])('refuses %p without encoding', (id) => {
    const build = pathToFunc(template);
    expect(() => build({ id, controlId: 'ctl_1' })).toThrow(/Parameter 'id'/);
  });

  test.each(['a..b', '...', 'pol_1', '.hidden'])('keeps %p inside its own segment', (id) => {
    const build = pathToFunc(template, { charEncoding: 'percent' });
    const pathname = pathnameOf(build({ id, controlId: 'ctl_1' }));
    expect(pathname.split('/')).toHaveLength(template.split('/').length);
    expect(pathname).toBe(`/v1/policies/${encodeURIComponent(id)}/controls/ctl_1`);
  });
});

interface PathCall {
  file: string;
  template: string;
  percent: boolean;
}

async function collectPathCalls(): Promise<PathCall[]> {
  const directory = `${sourceDirectory}funcs/`;
  const calls: PathCall[] = [];
  for (const file of await readdir(directory)) {
    const source = await readFile(`${directory}${file}`, 'utf8');
    const match = /pathToFunc\("([^"]+)"\)/.exec(source);
    if (!match?.[1] || !match[1].includes('{')) continue;
    calls.push({ file, template: match[1], percent: source.includes('charEncoding: "percent"') });
  }
  return calls;
}

describe('generated request builders', () => {
  test('every path parameter refuses dot-segments', async () => {
    const calls = await collectPathCalls();
    expect(calls.length).toBeGreaterThan(100);
    for (const call of calls) {
      const placeholders = [...call.template.matchAll(/\{([a-zA-Z0-9_]+?)\}/g)].map((m) => m[1] ?? '');
      const build = pathToFunc(call.template, { charEncoding: call.percent ? 'percent' : 'none' });
      for (const placeholder of placeholders) {
        for (const value of ['..', '.', '%2e%2e']) {
          const params = Object.fromEntries(placeholders.map((name) => [name, 'x']));
          params[placeholder] = value;
          let pathname: string | undefined;
          try {
            pathname = pathnameOf(build(params));
          } catch {
            continue;
          }
          // Only an encoded value may pass, and it must stay one segment.
          const expected = call.template.replace(/\{([a-zA-Z0-9_]+?)\}/g, (_, name: string) =>
            encodeURIComponent(params[name] ?? ''));
          expect({ file: call.file, pathname }).toEqual({ file: call.file, pathname: expected });
        }
      }
    }
  });

  test('url.ts keeps the dot-segment check after regeneration', async () => {
    const source = await readFile(`${sourceDirectory}lib/url.ts`, 'utf8');
    expect(source).toContain('assertPathSegment(placeholder, segment);');
    expect(source).toContain('const DOT_SEGMENT = /^(?:\\.|%2e){1,2}$/i;');
  });
});
