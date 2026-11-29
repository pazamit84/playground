import { describe, expect, it } from 'vitest';
import {
  fromMinor,
  InvalidAmountError,
  InvalidPercentageError,
  ISO4217_MINOR_UNITS,
  MAX_EVENT_AMOUNT_MINOR,
  minorUnitExponent,
  percentToPpm,
  ppmToPercent,
  roundHalfUpDiv,
  toMinor,
  UnsupportedCurrencyError,
} from '../../../src/domain/index.ts';

describe('minorUnitExponent', () => {
  it.each([
    ['USD', 2],
    ['JPY', 0],
    ['BHD', 3],
    ['KWD', 3],
    ['CLF', 4],
    ['XOF', 0],
    ['XAF', 0],
  ])('returns_the_iso_exponent_of_%s', (currency, exponent) => {
    expect(minorUnitExponent(currency)).toBe(exponent);
  });

  it.each(['XXX', 'XAU', 'XDR', 'usd', 'US', 'USDX', '', 'constructor'])(
    'throws_unsupported_currency_for_%j',
    (currency) => {
      expect(() => minorUnitExponent(currency)).toThrow(UnsupportedCurrencyError);
    },
  );

  it('reports_the_rejected_code_on_the_error', () => {
    const error = captureError(() => minorUnitExponent('usd'));

    expect(error).toBeInstanceOf(UnsupportedCurrencyError);
    expect((error as UnsupportedCurrencyError).currency).toBe('usd');
  });

  it('has_only_upper_case_codes_with_exponents_0_to_4', () => {
    for (const [currency, exponent] of Object.entries(ISO4217_MINOR_UNITS)) {
      expect(currency).toMatch(/^[A-Z]{3}$/);
      expect([0, 1, 2, 3, 4]).toContain(exponent);
    }
  });
});

describe('toMinor', () => {
  it.each([
    ['100.00', 'USD', 10000n],
    ['100', 'USD', 10000n],
    ['0.3', 'USD', 30n],
    ['1500', 'JPY', 1500n],
    ['1.5', 'BHD', 1500n],
    ['0', 'USD', 0n],
  ])('converts_%s_%s', (amount, currency, expected) => {
    expect(toMinor(amount, currency)).toBe(expected);
  });

  it.each([
    ['1.005', 'USD'],
    ['1.000', 'USD'],
    ['100.0', 'JPY'],
    ['-1', 'USD'],
    ['1e3', 'USD'],
    [' 1', 'USD'],
    ['.5', 'USD'],
    ['1.', 'USD'],
    ['', 'USD'],
  ])('rejects_%j_%s', (amount, currency) => {
    expect(() => toMinor(amount, currency)).toThrow(InvalidAmountError);
  });

  it('rejects_an_unsupported_currency', () => {
    expect(() => toMinor('1.00', 'XXX')).toThrow(UnsupportedCurrencyError);
  });

  it('converts_the_event_limit_without_precision_loss', () => {
    const minor = toMinor('10000000000000.00', 'USD');

    expect(minor).toBe(MAX_EVENT_AMOUNT_MINOR);
    expect(fromMinor(minor, 'USD')).toBe('10000000000000.00');
  });
});

describe('fromMinor', () => {
  it.each([
    [8970n, 'USD', '89.70'],
    [-8000n, 'USD', '-80.00'],
    [5n, 'USD', '0.05'],
    [-5n, 'USD', '-0.05'],
    [0n, 'USD', '0.00'],
    [1500n, 'JPY', '1500'],
    [-1500n, 'JPY', '-1500'],
    [1500n, 'BHD', '1.500'],
  ])('formats_%s_%s', (minor, currency, expected) => {
    expect(fromMinor(minor, currency)).toBe(expected);
  });
});

describe('roundHalfUpDiv', () => {
  it.each([
    [29725n, 1000n, 30n],
    [29724n, 1000n, 30n],
    [29499n, 1000n, 29n],
    [5n, 10n, 1n],
    [4n, 10n, 0n],
    [0n, 7n, 0n],
  ])('divides_%s_by_%s', (numerator, denominator, expected) => {
    expect(roundHalfUpDiv(numerator, denominator)).toBe(expected);
  });

  it.each([
    [-1n, 10n],
    [1n, 0n],
    [1n, -1n],
  ])('throws_range_error_for_%s_by_%s', (numerator, denominator) => {
    expect(() => roundHalfUpDiv(numerator, denominator)).toThrow(RangeError);
  });
});

describe('percentToPpm', () => {
  it.each([
    ['10', 100000],
    ['2.9', 29000],
    ['0.0001', 1],
    ['100', 1000000],
    ['100.0000', 1000000],
    ['0', 0],
  ])('converts_%s', (percentage, expected) => {
    expect(percentToPpm(percentage)).toBe(expected);
  });

  it.each(['100.0001', '2.90001', '-1', 'abc', '', '1000', '.5'])('rejects_%j', (percentage) => {
    expect(() => percentToPpm(percentage)).toThrow(InvalidPercentageError);
  });
});

describe('ppmToPercent', () => {
  it.each([
    [100000, '10.0000'],
    [29000, '2.9000'],
    [1, '0.0001'],
    [0, '0.0000'],
    [1000000, '100.0000'],
  ])('formats_%s', (ppm, expected) => {
    expect(ppmToPercent(ppm)).toBe(expected);
  });
});

function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('expected the action to throw');
}
