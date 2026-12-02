import { applyDecorators, SetMetadata } from '@nestjs/common';
import {
  ANY_PERMISSION_KEY,
  PERMISSIONS_KEY,
  RequiredPermission,
} from './permission.guard';

/**
 * Like `@RequirePermission`, but the caller needs only one of the given
 * permissions. The first one is also stored as the `@RequirePermission`
 * metadata, so the audit log records it, and a guard that does not read this
 * decorator requires it alone.
 *
 * @example
 * @RequireAnyPermission(
 *   { resource: 'integration', actions: ['update'] },
 *   { resource: 'task', actions: ['update'] },
 * )
 */
export const RequireAnyPermission = (
  primary: RequiredPermission,
  ...alternatives: RequiredPermission[]
) =>
  applyDecorators(
    SetMetadata(PERMISSIONS_KEY, [primary]),
    SetMetadata(ANY_PERMISSION_KEY, [primary, ...alternatives]),
  );
