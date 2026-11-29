import { describe, expect, it } from 'vitest';
import { ApiError } from '../../../src/api/api-error.ts';
import {
  mapRuleError,
  parseRuleBody,
  requestHashOf,
  serializeRuleVersion,
} from '../../../src/api/fee-rule-body.ts';
import {
  EffectiveFromInPastError,
  type FeeRuleVersion,
  IdempotencyConflictError,
  InvalidFeeRuleError,
  PlatformNotFoundError,
} from '../../../src/fee-rules/index.ts';
import { captureError } from '../../support/errors.ts';

const VERSION: FeeRuleVersion = {
  id: '6f0d8e7a-3c1b-4d2e-9a4f-1b2c3d4e5f60',
  platformId: 'P1',
  vendorId: null,
  ratePpm: 29_000,
  fixedAmounts: { USD: 30n, JPY: 5n },
  effectiveFrom: new Date('2026-12-01T00:00:00Z'),
  createdAt: new Date('2026-11-25T10:00:00Z'),
  createdBy: 'admin-1',
  createdByRole: 'platform_admin',
};

function expectInvalidRequest(action: () => unknown, detail: string): void {
  const error = captureError(action);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 400, code: 'invalid_request', detail });
}

describe('parseRuleBody', () => {
  it('converts_percentage_fixed_amounts_and_effective_time', () => {
    expect(
      parseRuleBody({
        percentage: '10',
        fixed_amounts: { USD: '0.30', JPY: '5' },
        effective_from: '2026-12-01T01:00:00+01:00',
      }),
    ).toEqual({
      ratePpm: 100_000,
      fixedAmounts: { USD: 30n, JPY: 5n },
      effectiveFrom: new Date('2026-12-01T00:00:00Z'),
    });
  });

  it('leaves_effective_time_null_when_absent', () => {
    expect(parseRuleBody({ percentage: '2.9' })).toEqual({
      ratePpm: 29_000,
      fixedAmounts: {},
      effectiveFrom: null,
    });
  });

  it('parses_inherit_default_as_no_rate', () => {
    expect(parseRuleBody({ inherit_default: true })).toEqual({
      ratePpm: null,
      fixedAmounts: {},
      effectiveFrom: null,
    });
  });

  it('rejects_a_percentage_over_100', () => {
    expectInvalidRequest(
      () => parseRuleBody({ percentage: '101' }),
      'percentage must be 0–100 with at most 4 decimals',
    );
  });

  it.each([
    [{ USD: '0.305' }, 'fixed_amounts.USD: at most 2 decimals'],
    [{ JPY: '1.5' }, 'fixed_amounts.JPY: no decimals allowed'],
    [{ XXX: '1' }, 'fixed_amounts.XXX: unsupported currency'],
  ])('rejects_fixed_amounts_%j', (fixedAmounts, detail) => {
    expectInvalidRequest(
      () => parseRuleBody({ percentage: '10', fixed_amounts: fixedAmounts }),
      detail,
    );
  });
});

describe('serializeRuleVersion', () => {
  it('formats_the_rate_and_fixed_amounts_as_decimals', () => {
    expect(serializeRuleVersion(VERSION)).toEqual({
      id: VERSION.id,
      platform_id: 'P1',
      vendor_id: null,
      percentage: '2.9000',
      fixed_amounts: { USD: '0.30', JPY: '5' },
      inherit_default: false,
      effective_from: '2026-12-01T00:00:00.000Z',
      created_at: '2026-11-25T10:00:00.000Z',
      created_by: 'admin-1',
    });
  });

  it('marks_a_version_without_a_rate_as_inheriting_the_default', () => {
    const serialized = serializeRuleVersion({
      ...VERSION,
      vendorId: 'V1',
      ratePpm: null,
      fixedAmounts: {},
    });

    expect(serialized).toMatchObject({
      percentage: null,
      inherit_default: true,
      fixed_amounts: {},
    });
  });
});

describe('requestHashOf', () => {
  const body = { percentage: '10', fixed_amounts: { USD: '0.30', EUR: '0.25' } };

  it('is_the_same_for_the_same_body_whatever_the_key_order', () => {
    const reordered = { fixed_amounts: { EUR: '0.25', USD: '0.30' }, percentage: '10' };

    expect(requestHashOf({ platformId: 'P1', vendorId: null }, reordered)).toBe(
      requestHashOf({ platformId: 'P1', vendorId: null }, body),
    );
  });

  it('differs_between_the_platform_default_and_a_vendor_override', () => {
    expect(requestHashOf({ platformId: 'P1', vendorId: null }, body)).not.toBe(
      requestHashOf({ platformId: 'P1', vendorId: 'V1' }, body),
    );
  });

  it('is_a_sha256_hex_digest', () => {
    expect(requestHashOf({ platformId: 'P1', vendorId: null }, body)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('mapRuleError', () => {
  it.each([
    [new EffectiveFromInPastError(), 422, 'effective_from_in_past'],
    [new IdempotencyConflictError('reused'), 409, 'idempotency_key_reused'],
    [new PlatformNotFoundError('P404'), 404, 'not_found'],
    [new InvalidFeeRuleError('no rate'), 400, 'invalid_request'],
  ])('maps_%s', (error, status, code) => {
    expect(captureError(() => mapRuleError(error))).toMatchObject({ status, code });
  });

  it('gives_the_past_effective_time_detail', () => {
    expect(captureError(() => mapRuleError(new EffectiveFromInPastError()))).toMatchObject({
      detail: 'effective time cannot be in the past',
    });
  });

  it('rethrows_unknown_errors', () => {
    const unknown = new Error('boom');

    expect(captureError(() => mapRuleError(unknown))).toBe(unknown);
  });
});
