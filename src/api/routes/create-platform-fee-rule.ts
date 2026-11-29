import { createRuleVersion } from '../../fee-rules/index.ts';
import type { schema } from '../contracts/create-platform-fee-rule.ts';
import {
  mapRuleError,
  parseRuleBody,
  requestHashOf,
  serializeRuleVersion,
} from '../fee-rule-body.ts';
import type { RouteHandler } from '../types.ts';

export const handler: RouteHandler<typeof schema> = async ({
  params,
  headers,
  body,
  claims,
  deps,
  now,
}) => {
  const scope = { platformId: params.platformId, vendorId: null };
  const idempotencyKey = headers['idempotency-key'] ?? null;
  const version = await createRuleVersion(
    deps.db,
    {
      ...scope,
      ...parseRuleBody(body),
      idempotencyKey,
      requestHash: idempotencyKey === null ? null : requestHashOf(scope, body),
    },
    { sub: claims.sub, role: claims.role },
    now,
  ).catch(mapRuleError);
  // An idempotent replay returns the version the first request created, with the same 201.
  return { status: 201, body: serializeRuleVersion(version) };
};
