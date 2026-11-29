import { ISO4217_MINOR_UNITS } from './iso4217.ts';

/** Thrown for a currency code that isn't a current ISO 4217 code with a minor unit. */
export class UnsupportedCurrencyError extends Error {
  readonly currency: string;

  constructor(currency: string) {
    super(`Unsupported currency: ${JSON.stringify(currency)}`);
    this.name = 'UnsupportedCurrencyError';
    this.currency = currency;
  }
}

/** Thrown for a decimal amount string that isn't a plain non-negative decimal of valid scale. */
export class InvalidAmountError extends Error {
  override name = 'InvalidAmountError';
}

/** Thrown for a percentage string that isn't 0–100 with at most four decimals. */
export class InvalidPercentageError extends Error {
  override name = 'InvalidPercentageError';
}

/** The largest amount, in minor units, that a single event may carry. */
export const MAX_EVENT_AMOUNT_MINOR = 10n ** 15n;

const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;
const DECIMAL_AMOUNT_PATTERN = /^(\d+)(?:\.(\d+))?$/;
const PERCENTAGE_PATTERN = /^(\d{1,3})(?:\.(\d{1,4}))?$/;

const PERCENT_DECIMALS = 4;
const PPM_PER_PERCENT = 10_000;
const MAX_PERCENT_PPM = 100 * PPM_PER_PERCENT;

/**
 * Returns the number of minor-unit digits of an ISO 4217 currency (2 for USD, 0 for JPY).
 *
 * @throws {UnsupportedCurrencyError} for an unknown or non-upper-case code.
 */
export function minorUnitExponent(currency: string): number {
  // The pattern check also keeps inherited object keys such as "constructor" out of the lookup.
  const exponent = CURRENCY_CODE_PATTERN.test(currency) ? ISO4217_MINOR_UNITS[currency] : undefined;
  if (exponent === undefined) {
    throw new UnsupportedCurrencyError(currency);
  }
  return exponent;
}

/**
 * Converts a decimal amount string to minor units without floating point: `"100.00"` USD is
 * `10000n`, `"100"` USD is `10000n`.
 *
 * @throws {InvalidAmountError} for a malformed string or more decimals than the currency has.
 * @throws {UnsupportedCurrencyError} for an unknown currency.
 */
export function toMinor(amount: string, currency: string): bigint {
  const exponent = minorUnitExponent(currency);
  const match = DECIMAL_AMOUNT_PATTERN.exec(amount);
  if (!match) {
    throw new InvalidAmountError(`Invalid amount ${JSON.stringify(amount)}: expected a decimal`);
  }
  const [, wholePart = '', fractionPart = ''] = match;
  if (fractionPart.length > exponent) {
    throw new InvalidAmountError(
      `Invalid amount ${JSON.stringify(amount)}: excess scale for ${currency}, ` +
        `which has ${exponent} decimals`,
    );
  }
  return BigInt(wholePart + fractionPart.padEnd(exponent, '0'));
}

/** Formats minor units as a decimal string with exactly the currency's decimals: `-8000n` USD is `"-80.00"`. */
export function fromMinor(minor: bigint, currency: string): string {
  const exponent = minorUnitExponent(currency);
  const sign = minor < 0n ? '-' : '';
  const digits = (minor < 0n ? -minor : minor).toString().padStart(exponent + 1, '0');
  if (exponent === 0) {
    return sign + digits;
  }
  const wholeDigits = digits.slice(0, -exponent);
  const fractionDigits = digits.slice(-exponent);
  return `${sign}${wholeDigits}.${fractionDigits}`;
}

/**
 * Divides and rounds half up: `numerator / denominator` with .5 rounded away from zero.
 *
 * @throws {RangeError} when `numerator < 0` or `denominator <= 0`.
 */
export function roundHalfUpDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) {
    throw new RangeError(
      `roundHalfUpDiv needs numerator >= 0 and denominator > 0, got ${numerator} / ${denominator}`,
    );
  }
  return (2n * numerator + denominator) / (2n * denominator);
}

/**
 * Converts a percentage string (0–100, at most four decimals) to parts per million:
 * `"2.9"` is `29000`.
 *
 * @throws {InvalidPercentageError} for a malformed or out-of-range percentage.
 */
export function percentToPpm(percentage: string): number {
  const match = PERCENTAGE_PATTERN.exec(percentage);
  if (!match) {
    throw new InvalidPercentageError(
      `Invalid percentage ${JSON.stringify(percentage)}: expected 0–100 with at most ` +
        `${PERCENT_DECIMALS} decimals`,
    );
  }
  const [, wholePart = '', fractionPart = ''] = match;
  const ppm = Number(wholePart + fractionPart.padEnd(PERCENT_DECIMALS, '0'));
  if (ppm > MAX_PERCENT_PPM) {
    throw new InvalidPercentageError(
      `Invalid percentage ${JSON.stringify(percentage)}: must not exceed 100`,
    );
  }
  return ppm;
}

/** Formats parts per million as a percentage with exactly four decimals: `100000` is `"10.0000"`. */
export function ppmToPercent(ppm: number): string {
  const digits = ppm.toString().padStart(PERCENT_DECIMALS + 1, '0');
  return `${digits.slice(0, -PERCENT_DECIMALS)}.${digits.slice(-PERCENT_DECIMALS)}`;
}
