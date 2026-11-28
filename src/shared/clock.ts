/** The source of the current time. Inject it so that time-dependent code is testable. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = {
  now: () => new Date(),
};

/** A clock that only moves when a test tells it to. */
export interface TestClock extends Clock {
  set(date: Date): void;
  advance(ms: number): void;
}

/**
 * Creates a test clock starting at `start`. It stores epoch milliseconds and hands out new
 * `Date` objects, so callers that mutate a returned date can't move the clock.
 */
export function createTestClock(start: Date): TestClock {
  let currentEpochMs = start.getTime();
  return {
    now: () => new Date(currentEpochMs),
    set: (date) => {
      currentEpochMs = date.getTime();
    },
    advance: (ms) => {
      currentEpochMs += ms;
    },
  };
}
