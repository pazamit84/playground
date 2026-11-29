import type { Tx } from '../db/index.ts';
import type { EventTypeOrUnknown } from '../ingestion/index.ts';

/**
 * Marks an event ID as processed. Returns false when it already was. A concurrent transaction
 * marking the same ID waits for this one to commit or roll back, which is what makes processing
 * exactly-once.
 */
export async function insertProcessedEvent(
  tx: Tx,
  event: { eventId: string; eventType: EventTypeOrUnknown; receivedAt: Date },
): Promise<boolean> {
  const result = await tx.query(
    `INSERT INTO processed_event (event_id, event_type, received_at) VALUES ($1, $2, $3)
     ON CONFLICT (event_id) DO NOTHING`,
    [event.eventId, event.eventType, event.receivedAt],
  );
  return result.rowCount === 1;
}
