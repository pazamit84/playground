/** One message as received from an event source, independent of the transport. */
export interface InboundMessage {
  readonly body: string;
  /** The transport's message ID, used only in logs. */
  readonly sourceMessageId: string;
  /** How many times the transport has delivered this message, counting this delivery. */
  readonly receiveCount: number;
  /** When the publisher sent the message, for measuring ingestion lag. */
  readonly publishedAt: Date;
}

/**
 * Where events come from. The consumer knows only this port, so a new transport (Kafka, HTTP
 * push, a file replay) needs only a new adapter.
 */
export interface EventSource {
  /** Long-polls for up to `maxMessages`. Resolves to `[]` when idle or aborted. */
  receive(maxMessages: number, signal?: AbortSignal): Promise<InboundMessage[]>;
  /** Removes a message whose outcome is durably recorded. */
  ack(message: InboundMessage): Promise<void>;
  /** Makes a message visible again after `delaySeconds`, for redelivery. */
  release(message: InboundMessage, delaySeconds: number): Promise<void>;
}
