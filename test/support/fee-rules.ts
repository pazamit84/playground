import type { CreateRuleInput } from '../../src/fee-rules/index.ts';

/** A platform-default rule input for P1 at 10% with no fixed fee, with any field overridden. */
export function ruleInput(overrides: Partial<CreateRuleInput> = {}): CreateRuleInput {
  return {
    platformId: 'P1',
    vendorId: null,
    ratePpm: 100000,
    fixedAmounts: {},
    effectiveFrom: null,
    idempotencyKey: null,
    requestHash: null,
    ...overrides,
  };
}
