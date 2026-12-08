import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { getMetadataStorage } from 'class-validator';
import { MEMBER_REF_FIELDS } from './audit-log.constants';
import { AUDIT_BODY_KEYS_KEY } from './skip-audit-log.decorator';

type RouteArg = { index: number; data?: unknown };

function findBodyDto(
  controllerClass: Function,
  handlerName: string,
): Function | null {
  const args = Reflect.getMetadata(
    ROUTE_ARGS_METADATA,
    controllerClass,
    handlerName,
  ) as Record<string, RouteArg> | undefined;
  if (!args) return null;

  const bodyEntry = Object.entries(args).find(
    ([key, arg]) =>
      key.split(':')[0] === String(RouteParamtypes.BODY) &&
      arg.data === undefined,
  );
  if (!bodyEntry) return null;

  const paramTypes = Reflect.getMetadata(
    'design:paramtypes',
    controllerClass.prototype,
    handlerName,
  ) as Function[] | undefined;
  const dto = paramTypes?.[bodyEntry[1].index];
  if (!dto || dto === Object) return null;
  return dto;
}

/**
 * Lists the body property names the route's DTO accepts, read from
 * class-validator metadata, or from @AuditBodyKeys on an inline-typed route.
 * Returns null when neither is available.
 */
export function getAcceptedBodyKeys({
  controllerClass,
  handlerName,
}: {
  controllerClass: Function | undefined;
  handlerName: string | undefined;
}): Set<string> | null {
  if (!controllerClass || !handlerName) return null;
  const handler: unknown = controllerClass.prototype?.[handlerName];
  const declared =
    typeof handler === 'function'
      ? (Reflect.getMetadata(AUDIT_BODY_KEYS_KEY, handler) as
          | string[]
          | undefined)
      : undefined;
  if (declared) return new Set(declared);

  const dto = findBodyDto(controllerClass, handlerName);
  if (!dto) return null;

  const metadatas = getMetadataStorage().getTargetValidationMetadatas(
    dto,
    '',
    true,
    false,
  );
  if (metadatas.length === 0) return null;
  return new Set(metadatas.map((m) => m.propertyName));
}

/**
 * Drops body keys the route does not accept. When the accepted keys are
 * unknown, only member references are dropped, so no member name is resolved
 * or recorded from unvalidated input.
 */
export function filterAuditBody({
  body,
  acceptedKeys,
}: {
  body: Record<string, unknown> | undefined;
  acceptedKeys: Set<string> | null;
}): Record<string, unknown> | undefined {
  if (!body || typeof body !== 'object') return body;
  return Object.fromEntries(
    Object.entries(body).filter(([key]) =>
      acceptedKeys ? acceptedKeys.has(key) : !Object.hasOwn(MEMBER_REF_FIELDS, key),
    ),
  );
}
