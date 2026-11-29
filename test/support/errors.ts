/** Awaits `action` and returns what it rejected with, failing the test if it resolved. */
export async function captureRejection(action: () => Promise<unknown>): Promise<unknown> {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('expected the action to reject');
}

/** Returns the Postgres SQLSTATE code of a `pg` error, or undefined for any other value. */
export function sqlStateOf(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return String(error.code);
  }
  return undefined;
}

/** Runs `action` and returns what it threw, failing the test if it returned. */
export function captureError(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('expected the action to throw');
}
