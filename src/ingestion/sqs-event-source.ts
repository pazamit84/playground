// The SQS adapter of the event source.
//
// The queue is provisioned outside this service and must have: a visibility timeout of 60 s,
// retention of 14 days, a redrive policy to `balance-events-dlq` after maxReceiveCount = 10,
// and SSE-KMS encryption.
import {
  ChangeMessageVisibilityCommand,
  DeleteMessageCommand,
  type Message,
  ReceiveMessageCommand,
  SQSClient,
} from '@aws-sdk/client-sqs';
import type { EventSource, InboundMessage } from './event-source.ts';

export interface SqsEventSourceConfig {
  queueUrl: string;
  region: string;
  /** Set only to point at LocalStack. */
  endpoint: string | null;
  waitTimeSeconds?: number;
}

const DEFAULT_WAIT_TIME_SECONDS = 20;
const MAX_MESSAGES_PER_RECEIVE = 10;
const MAX_ATTEMPTS = 3;
// Longer than the 20 s long poll, so a receive isn't cut off while it waits.
const REQUEST_TIMEOUT_MS = 25_000;
const CONNECTION_TIMEOUT_MS = 3_000;

/** Creates an event source that long-polls one SQS queue. */
export function createSqsEventSource(config: SqsEventSourceConfig): EventSource {
  const client = new SQSClient({
    region: config.region,
    endpoint: config.endpoint ?? undefined,
    maxAttempts: MAX_ATTEMPTS,
    retryMode: 'standard',
    requestHandler: {
      requestTimeout: REQUEST_TIMEOUT_MS,
      connectionTimeout: CONNECTION_TIMEOUT_MS,
    },
  });
  // The receipt handle is an SQS detail, so it stays here instead of on the message.
  const receiptHandles = new WeakMap<InboundMessage, string>();

  function receiptHandleOf(message: InboundMessage): string {
    const receiptHandle = receiptHandles.get(message);
    if (receiptHandle === undefined) {
      throw new Error(`Message ${message.sourceMessageId} was not received from this source`);
    }
    return receiptHandle;
  }

  return {
    async receive(maxMessages, signal) {
      const messages = await receiveMessages(client, {
        queueUrl: config.queueUrl,
        maxMessages: Math.min(maxMessages, MAX_MESSAGES_PER_RECEIVE),
        waitTimeSeconds: config.waitTimeSeconds ?? DEFAULT_WAIT_TIME_SECONDS,
        signal,
      });
      return messages.map((sqsMessage) => {
        const message = toInboundMessage(sqsMessage);
        receiptHandles.set(message, sqsMessage.ReceiptHandle ?? '');
        return message;
      });
    },
    async ack(message) {
      await client.send(
        new DeleteMessageCommand({
          QueueUrl: config.queueUrl,
          ReceiptHandle: receiptHandleOf(message),
        }),
      );
    },
    async release(message, delaySeconds) {
      await client.send(
        new ChangeMessageVisibilityCommand({
          QueueUrl: config.queueUrl,
          ReceiptHandle: receiptHandleOf(message),
          VisibilityTimeout: delaySeconds,
        }),
      );
    },
  };
}

async function receiveMessages(
  client: SQSClient,
  request: {
    queueUrl: string;
    maxMessages: number;
    waitTimeSeconds: number;
    signal: AbortSignal | undefined;
  },
): Promise<Message[]> {
  try {
    const response = await client.send(
      new ReceiveMessageCommand({
        QueueUrl: request.queueUrl,
        MaxNumberOfMessages: request.maxMessages,
        WaitTimeSeconds: request.waitTimeSeconds,
        MessageSystemAttributeNames: ['ApproximateReceiveCount', 'SentTimestamp'],
      }),
      { abortSignal: request.signal },
    );
    return response.Messages ?? [];
  } catch (error) {
    if (request.signal?.aborted) {
      return [];
    }
    throw error;
  }
}

function toInboundMessage(message: Message): InboundMessage {
  return {
    body: message.Body ?? '',
    sourceMessageId: message.MessageId ?? '',
    receiveCount: Number(message.Attributes?.ApproximateReceiveCount ?? 1),
    publishedAt: new Date(Number(message.Attributes?.SentTimestamp ?? 0)),
  };
}
