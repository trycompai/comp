import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  findUnauditedMutationHandlers,
  scanController,
} from './audit-coverage.scan';

describe('audit coverage of authenticated mutation routes', () => {
  // A mutation without permission metadata is invisible to the audit
  // interceptor, so every one must declare a permission or opt out explicitly.
  it('gives every guarded POST/PUT/PATCH/DELETE handler a permission or @SkipAuditLog', () => {
    const unaudited = findUnauditedMutationHandlers(join(__dirname, '..'));

    expect(unaudited.map(({ file, handler }) => `${file}#${handler}`)).toEqual([]);
  });

  it('flags a guarded mutation that declares neither', () => {
    const source = readFileSync(
      join(__dirname, '__fixtures__', 'audit-coverage', 'sample.controller.txt'),
      'utf8',
    );

    expect(scanController({ source, file: 'sample' })).toEqual([
      { file: 'sample', handler: 'unaudited' },
    ]);
  });
});
