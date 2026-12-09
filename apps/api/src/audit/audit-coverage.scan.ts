import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const MUTATION_DECORATOR = /@(Post|Put|Patch|Delete)\(/;
const AUTH_GUARD = /@UseGuards\([^)]*\b(HybridAuthGuard|SessionOnlyGuard)\b/;
const AUDIT_METADATA =
  /@(RequirePermission|RequirePermissions|RequireAnyPermission|SkipAuditLog)\(/;
const METHOD_SIGNATURE =
  /^ {2}(?:(?:public|private|protected) )?(?:async )?([A-Za-z_]\w*)\s*\(/;

export interface UnauditedHandler {
  file: string;
  handler: string;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

function listControllerFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listControllerFiles(path);
    return entry.name.endsWith('.controller.ts') ? [path] : [];
  });
}

export function scanController({
  source,
  file,
}: {
  source: string;
  file: string;
}): UnauditedHandler[] {
  const classStart = source.search(/export class /);
  if (classStart < 0) return [];
  const header = source.slice(0, classStart);
  if (/@Public\(/.test(header)) return [];
  const classGuarded = AUTH_GUARD.test(header);
  const classAudited = AUDIT_METADATA.test(header);

  const lines = source.slice(classStart).split('\n');
  const found: UnauditedHandler[] = [];
  let segment: string[] = [];
  for (const line of lines) {
    const signature = METHOD_SIGNATURE.exec(line);
    if (!signature) {
      segment.push(line);
      continue;
    }
    const decorators = segment.join('\n');
    segment = [];
    if (!MUTATION_DECORATOR.test(decorators)) continue;
    if (/@Public\(/.test(decorators)) continue;
    if (!classGuarded && !AUTH_GUARD.test(decorators)) continue;
    if (classAudited || AUDIT_METADATA.test(decorators)) continue;
    found.push({ file, handler: signature[1] });
  }
  return found;
}

/**
 * Lists mutation handlers of authenticated controllers that carry neither
 * permission metadata (which the audit interceptor logs by) nor @SkipAuditLog.
 */
export function findUnauditedMutationHandlers(srcDir: string): UnauditedHandler[] {
  return listControllerFiles(srcDir).flatMap((path) =>
    scanController({
      source: stripComments(readFileSync(path, 'utf8')),
      file: relative(srcDir, path),
    }),
  );
}
