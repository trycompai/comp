import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const repositoryRoot = resolve(import.meta.dir, '../..');
const logoDevKeyPattern = /pk_[A-Za-z0-9_-]{15,}/;
const skippedExtensions = /\.(lock|lockb|png|jpe?g|gif|webp|ico|pdf|woff2?|ttf|otf|eot|zip|gz|mp4|mov)$/i;

function trackedTextFiles(): string[] {
  const result = Bun.spawnSync(['git', 'ls-files', '-z'], { cwd: repositoryRoot });
  if (result.exitCode !== 0) throw new Error('git ls-files failed');
  return result.stdout
    .toString()
    .split('\0')
    .filter((path) => path.length > 0 && !skippedExtensions.test(path));
}

describe('hardcoded logo.dev keys', () => {
  test('no tracked file contains a logo.dev publishable key', () => {
    const offenders = trackedTextFiles().filter((path) => {
      let content: string;
      try {
        content = readFileSync(join(repositoryRoot, path), 'utf8');
      } catch {
        return false;
      }
      return logoDevKeyPattern.test(content);
    });
    expect(offenders).toEqual([]);
  });
});
