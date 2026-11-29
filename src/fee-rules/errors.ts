/** Thrown when a fee rule names a platform that isn't registered. */
export class PlatformNotFoundError extends Error {
  readonly platformId: string;

  constructor(platformId: string) {
    super(`Platform ${platformId} does not exist`);
    this.name = 'PlatformNotFoundError';
    this.platformId = platformId;
  }
}

/** Thrown when a rule would take effect in the past, which would rewrite applied fees. */
export class EffectiveFromInPastError extends Error {
  override name = 'EffectiveFromInPastError';

  constructor() {
    super('effective time cannot be in the past');
  }
}

/** Thrown when an idempotency key is reused with a different request. */
export class IdempotencyConflictError extends Error {
  override name = 'IdempotencyConflictError';
}

/** Thrown for a rule that can't exist, such as a platform default without a rate. */
export class InvalidFeeRuleError extends Error {
  override name = 'InvalidFeeRuleError';
}
