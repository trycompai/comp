import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(import.meta.dir, '../../..');
const APPS_WITH_COPIES = ['app', 'portal', 'framework-editor', 'api'];

describe('app copies of ssl-config', () => {
  const source = readFileSync(join(import.meta.dir, 'ssl-config.ts'), 'utf8');

  for (const app of APPS_WITH_COPIES) {
    it(`apps/${app}/prisma/ssl-config.ts is the same as packages/db/src/ssl-config.ts`, () => {
      const copy = readFileSync(join(REPO_ROOT, 'apps', app, 'prisma', 'ssl-config.ts'), 'utf8');
      expect(copy).toBe(source);
    });
  }
});
