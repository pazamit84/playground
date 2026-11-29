import { createHash } from 'node:crypto';
import type { z } from 'zod';
import {
  fromMinor,
  InvalidAmountError,
  InvalidPercentageError,
  minorUnitExponent,
  percentToPpm,
  ppmToPercent,
  toMinor,
  UnsupportedCurrencyError,
} from '../domain/index.ts';
import {
  EffectiveFromInPastError,
  type FeeRuleVersion,
  IdempotencyConflictError,
  InvalidFeeRuleError,
  PlatformNotFoundError,
} from '../fee-rules/index.ts';
import { ApiError } from './api-error.ts';
import type { feeRuleVersionOut } from './contracts/common.ts';
import { stableJson } from './stable-json.ts';

/** A fee-rule request body in the units the fee-rule module stores. */
export interface ParsedRuleBody {
  ratePpm: number | null;
  fixedAmounts: Record<string, bigint>;
  /** Null when the body has no effective time, which means now. */
  effectiveFrom: Date | null;
}

export interface RuleBody {
  percentage?: string;
  fixed_amounts?: Record<string, string>;
  inherit_default?: true;
  effective_from?: string;
}

function invalidRequest(detail: string): ApiError {
  return new ApiError(400, 'invalid_request', detail);
}

/**
 * Converts a validated rule body to rate and minor units.
 *
 * @throws {ApiError} 400 `invalid_request` for a percentage over 100, or a fixed amount in an
 *   unsupported currency or with more decimals than the currency has.
 */
export function parseRuleBody(body: RuleBody): ParsedRuleBody {
  const effectiveFrom = body.effective_from === undefined ? null : new Date(body.effective_from);
  if (body.inherit_default === true) {
    return { ratePpm: null, fixedAmounts: {}, effectiveFrom };
  }
  if (body.percentage === undefined) {
    throw invalidRequest('body.percentage: is required');
  }
  return {
    ratePpm: parsePercentage(body.percentage),
    fixedAmounts: parseFixedAmounts(body.fixed_amounts ?? {}),
    effectiveFrom,
  };
}

function parsePercentage(percentage: string): number {
  try {
    return percentToPpm(percentage);
  } catch (error) {
    if (error instanceof InvalidPercentageError) {
      throw invalidRequest('percentage must be 0–100 with at most 4 decimals');
    }
    throw error;
  }
}

function parseFixedAmounts(amounts: Record<string, string>): Record<string, bigint> {
  const parsed: Record<string, bigint> = {};
  for (const [currency, amount] of Object.entries(amounts)) {
    try {
      parsed[currency] = toMinor(amount, currency);
    } catch (error) {
      if (error instanceof UnsupportedCurrencyError) {
        throw invalidRequest(`fixed_amounts.${currency}: unsupported currency`);
      }
      if (error instanceof InvalidAmountError) {
        throw invalidRequest(`fixed_amounts.${currency}: ${decimalsAllowed(currency)}`);
      }
      throw error;
    }
  }
  return parsed;
}

function decimalsAllowed(currency: string): string {
  const decimals = minorUnitExponent(currency);
  return decimals === 0 ? 'no decimals allowed' : `at most ${decimals} decimals`;
}

/**
 * Fingerprints a rule request for idempotency. The scope is part of the hash, so the same body
 * sent for the platform default and for a vendor override never counts as the same request.
 */
export function requestHashOf(
  scope: { platformId: string; vendorId: string | null },
  body: unknown,
): string {
  return createHash('sha256').update(stableJson({ scope, body })).digest('hex');
}

export function serializeRuleVersion(version: FeeRuleVersion): z.infer<typeof feeRuleVersionOut> {
  return {
    id: version.id,
    platform_id: version.platformId,
    vendor_id: version.vendorId,
    percentage: version.ratePpm === null ? null : ppmToPercent(version.ratePpm),
    fixed_amounts: Object.fromEntries(
      Object.entries(version.fixedAmounts).map(([currency, minor]) => [
        currency,
        fromMinor(minor, currency),
      ]),
    ),
    inherit_default: version.ratePpm === null,
    effective_from: version.effectiveFrom.toISOString(),
    created_at: version.createdAt.toISOString(),
    created_by: version.createdBy,
  };
}

/** Maps the fee-rule module's errors to API errors, and rethrows anything else. */
export function mapRuleError(error: unknown): never {
  if (error instanceof EffectiveFromInPastError) {
    throw new ApiError(422, 'effective_from_in_past', 'effective time cannot be in the past');
  }
  if (error instanceof IdempotencyConflictError) {
    throw new ApiError(
      409,
      'idempotency_key_reused',
      'the idempotency key was already used for a different request',
    );
  }
  if (error instanceof PlatformNotFoundError) {
    throw new ApiError(404, 'not_found', `platform ${error.platformId} not found`);
  }
  if (error instanceof InvalidFeeRuleError) {
    throw invalidRequest(error.message);
  }
  throw error;
}
