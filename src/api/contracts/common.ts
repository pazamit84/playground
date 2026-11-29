import { z } from 'zod';

export const idSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/);
export const eventIdSchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);
export const currencySchema = z.string().regex(/^[A-Z]{3}$/);
/** A signed decimal amount, for example "89.70" or "-80.00". */
export const moneyOut = z.string().regex(/^-?\d+(\.\d+)?$/);
/** RFC 3339 with an offset. */
export const timestampIn = z.iso.datetime({ offset: true });
/** ISO 8601 UTC, as `Date#toISOString` writes it. */
export const timestampOut = z.string();
/** YYYY-MM-DD. */
export const dayIn = z.iso.date();
export const limitIn = z.coerce.number().int().min(1).max(100).default(50);
export const cursorIn = z.string().min(1).max(1024).optional();

/** An RFC 9457 problem details body. */
export const problem = z.object({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  code: z.string(),
  detail: z.string(),
});

export const errorResponses = {
  400: problem,
  401: problem,
  403: problem,
  404: problem,
  409: problem,
  422: problem,
  429: problem,
  500: problem,
  501: problem,
  503: problem,
};

export const pageOf = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), next_cursor: z.string().nullable() });

export const platformParams = z.strictObject({ platformId: idSchema });
export const vendorParams = z.strictObject({ platformId: idSchema, vendorId: idSchema });

export const feeRuleVersionOut = z.object({
  id: z.uuid(),
  platform_id: z.string(),
  vendor_id: z.string().nullable(),
  /** "10.0000"; null when the version makes a vendor inherit the platform default. */
  percentage: z.string().nullable(),
  /** Currency → decimal amount, for example { "USD": "0.30" }. */
  fixed_amounts: z.record(z.string(), z.string()),
  inherit_default: z.boolean(),
  effective_from: timestampOut,
  created_at: timestampOut,
  created_by: z.string(),
});

export const balanceOut = z.object({
  currency: z.string(),
  amount: moneyOut,
  last_applied_at: timestampOut.nullable(),
  last_occurred_at: timestampOut.nullable(),
});

const feeRuleFields = {
  percentage: z.string().regex(/^\d{1,3}(\.\d{1,4})?$/),
  fixed_amounts: z.record(currencySchema, z.string().regex(/^\d+(\.\d+)?$/)).optional(),
  effective_from: timestampIn.optional(),
};

export const feeRuleBody = z.strictObject(feeRuleFields);
export const inheritDefaultBody = z.strictObject({
  inherit_default: z.literal(true),
  effective_from: timestampIn.optional(),
});

/** Not strict: every other request header passes through. */
export const idempotencyHeaders = z.object({
  'idempotency-key': z.string().min(1).max(128).optional(),
});
