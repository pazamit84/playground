import { GetQueueAttributesCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSqsEventSource, type EventSource } from '../../../src/ingestion/index.ts';
import { type LocalSqs, startSqs } from '../../support/localstack.ts';

let sqs: LocalSqs;
let client: SQSClient;
let queueSequence = 0;

beforeAll(async () => {
  sqs = await startSqs();
  client = new SQSClient({ region: sqs.region, endpoint: sqs.endpoint });
});

afterAll(async () => {
  client.destroy();
  await sqs.stop();
});

async function newQueue(): Promise<{ queueUrl: string; source: EventSource }> {
  queueSequence += 1;
  const queueUrl = await sqs.createQueue(`balance-events-${queueSequence}`);
  const source = createSqsEventSource({
    queueUrl,
    region: sqs.region,
    endpoint: sqs.endpoint,
    waitTimeSeconds: 1,
  });
  return { queueUrl, source };
}

async function send(queueUrl: string, body: string): Promise<string> {
  const sent = await client.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: body }));
  return sent.MessageId ?? '';
}

async function approximateMessageCount(queueUrl: string): Promise<number> {
  const attributes = await client.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    }),
  );
  return (
    Number(attributes.Attributes?.ApproximateNumberOfMessages) +
    Number(attributes.Attributes?.ApproximateNumberOfMessagesNotVisible)
  );
}

describe('createSqsEventSource', () => {
  it('receives_a_sent_message_and_deletes_it_on_ack', async () => {
    const { queueUrl, source } = await newQueue();
    const sentBefore = Date.now() - 1000;
    const messageId = await send(queueUrl, '{"hello":"world"}');

    const [received] = await source.receive(10);

    expect(received).toMatchObject({
      body: '{"hello":"world"}',
      sourceMessageId: messageId,
      receiveCount: 1,
    });
    expect(received?.publishedAt.getTime()).toBeGreaterThanOrEqual(sentBefore);
    if (!received) {
      throw new Error('expected a message');
    }
    await source.ack(received);
    expect(await approximateMessageCount(queueUrl)).toBe(0);
  });

  it('makes_a_released_message_receivable_again', async () => {
    const { queueUrl, source } = await newQueue();
    await send(queueUrl, 'again');
    const [first] = await source.receive(10);
    if (!first) {
      throw new Error('expected a message');
    }

    await source.release(first, 0);
    const [second] = await source.receive(10);

    expect(second).toMatchObject({ body: 'again', receiveCount: 2 });
  });

  it('returns_an_empty_batch_from_an_idle_queue', async () => {
    const { source } = await newQueue();

    expect(await source.receive(10)).toEqual([]);
  });

  it('returns_an_empty_batch_when_the_receive_is_aborted', async () => {
    const { source } = await newQueue();
    const controller = new AbortController();

    const receiving = source.receive(10, controller.signal);
    controller.abort();

    expect(await receiving).toEqual([]);
  });
});
