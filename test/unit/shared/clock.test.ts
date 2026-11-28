import { describe, expect, it } from 'vitest';
import { createTestClock, systemClock } from '../../../src/shared/clock.ts';

const START = new Date('2026-11-25T10:00:00Z');

describe('createTestClock', () => {
  it('starts_at_the_given_time', () => {
    const clock = createTestClock(START);

    expect(clock.now().toISOString()).toBe('2026-11-25T10:00:00.000Z');
  });

  it('moves_forward_by_the_advanced_milliseconds', () => {
    const clock = createTestClock(START);

    clock.advance(1000);

    expect(clock.now().toISOString()).toBe('2026-11-25T10:00:01.000Z');
  });

  it('jumps_to_the_set_time', () => {
    const clock = createTestClock(START);

    clock.set(new Date('2027-01-01T00:00:00Z'));

    expect(clock.now().toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });

  it('is_not_moved_by_mutating_a_returned_date', () => {
    const clock = createTestClock(START);

    clock.now().setUTCFullYear(2000);

    expect(clock.now().toISOString()).toBe('2026-11-25T10:00:00.000Z');
  });

  it('is_not_moved_by_mutating_the_start_or_set_date', () => {
    const start = new Date(START);
    const clock = createTestClock(start);
    start.setUTCFullYear(2000);
    const later = new Date('2027-01-01T00:00:00Z');
    clock.set(later);
    later.setUTCFullYear(2000);

    expect(clock.now().toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('systemClock', () => {
  it('returns_the_current_time', () => {
    const before = Date.now();

    const now = systemClock.now().getTime();

    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });
});
