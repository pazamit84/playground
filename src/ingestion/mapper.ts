/** Turns a raw message body into the candidate object that `parseCanonicalEvent` validates. */
export interface EventMapper {
  toCanonical(body: string): unknown;
}

/**
 * The mapper for publishers that already send canonical event v1. A body that isn't JSON comes
 * back as the raw string, which then fails parsing as invalid data instead of throwing here.
 */
export const identityMapper: EventMapper = {
  toCanonical(body) {
    try {
      return JSON.parse(body);
    } catch (error) {
      if (error instanceof SyntaxError) {
        return body;
      }
      throw error;
    }
  },
};
