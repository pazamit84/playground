import { setTimeout as sleep } from 'node:timers/promises';
import { GetQueueAttributesCommand, SendMessageCommand, SQSClient } from '@aws-sdk/client-sqs';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSqsEventSource, identityMapper, runConsumer } from '../../src/ingestion/index.ts';
import { createEventProcessor } from '../../src/ledger/index.ts';
import { systemClock } from '../../src/shared/clock.ts';
import { createLogger } from '../../src/shared/logger.ts';
import { bearer, createTestApi, OPERATOR_CLAIMS, vendorAdminClaims } from '../support/api.ts';
import { createTestDatabase, type TestDatabase } from '../support/db.ts';
import { paymentCandidate } from '../support/events.ts';
import { type LocalSqs, startSqs } from '../support/localstack.ts';

const POLL_INTERVAL_MS = 200;
const BALANCE_DEADLINE_MS = 10_000;
const DRAIN_DEADLINE_MS = 15_000;
const ONE_HOUR_MS = 3_600_000;

let database: TestDatabase;
let sqs: LocalSqs;
let sqsClient: SQSClient;
let queueUrl: string;
let api: FastifyInstance;
const consumerController = new AbortController();
let consumer: Promise<void>;

beforeAll(async () => {
  [database, sqs] = await Promise.all([createTestDatabase(), startSqs()]);
  sqsClient = new SQSClient({ region: sqs.region, endpoint: sqs.endpoint });
  queueUrl = await sqs.createQueue('balance-events');
  const logger = createLogger({ level: 'silent', name: 'walking-skeleton' });
  const processor = createEventProcessor({ db: database.pool, clock: systemClock, logger });
  consumer = runConsumer({
    source: createSqsEventSource({
      queueUrl,
      region: sqs.region,
      endpoint: sqs.endpoint,
      waitTimeSeconds: 1,
    }),
    mapper: identityMapper,
    processor,
    concurrency: 2,
    signal: consumerController.signal,
    clock: systemClock,
    logger,
  });
  api = await createTestApi(database.pool, { clock: systemClock, processor });
});

afterAll(async () => {
  consumerController.abort();
  await consumer;
  await api?.close();
  sqsClient?.destroy();
  await sqs?.stop();
  await database?.drop();
});

function operatorPost(url: string, payload: object) {
  return api.inject({
    method: 'POST',
    url,
    headers: { authorization: bearer(OPERATOR_CLAIMS) },
    payload,
  });
}

async function usdBalanceOfV1(): Promise<string | undefined> {
  const response = await api.inject({
    url: '/v1/platforms/P1/vendors/V1/balances',
    headers: { authorization: bearer(vendorAdminClaims('P1', 'V1')) },
  });
  expect(response.statusCode).toBe(200);
  const balances: { currency: string; amount: string }[] = response.json().balances;
  return balances.find((balance) => balance.currency === 'USD')?.amount;
}

async function waitFor(condition: () => Promise<boolean>, deadlineMs: number): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (!(await condition())) {
    if (Date.now() > deadline) {
      throw new Error(`Condition not met within ${deadlineMs} ms`);
    }
    await sleep(POLL_INTERVAL_MS);
  }
}

async function queueIsEmpty(): Promise<boolean> {
  const { Attributes: attributes } = await sqsClient.send(
    new GetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible'],
    }),
  );
  return (
    Number(attributes?.ApproximateNumberOfMessages) === 0 &&
    Number(attributes?.ApproximateNumberOfMessagesNotVisible) === 0
  );
}

describe('walking skeleton', () => {
  it('turns_a_payment_on_sqs_into_a_balance_and_ignores_its_redelivery', async () => {
    expect(
      (await operatorPost('/v1/platforms', { platform_id: 'P1', name: 'P1' })).statusCode,
    ).toBe(201);
    const rule = await operatorPost('/v1/platforms/P1/fee-rules', {
      percentage: '10',
      fixed_amounts: { USD: '0.30' },
      effective_from: new Date(Date.now() - ONE_HOUR_MS).toISOString(),
    });
    expect(rule.statusCode).toBe(201);
    const payment = JSON.stringify({
      ...paymentCandidate({ amount: '100.00', currency: 'USD' }, 'evt-walking-skeleton'),
      occurred_at: new Date().toISOString(),
    });

    await sqsClient.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: payment }));
    await waitFor(async () => (await usdBalanceOfV1()) === '89.70', BALANCE_DEADLINE_MS);

    await sqsClient.send(new SendMessageCommand({ QueueUrl: queueUrl, MessageBody: payment }));
    await waitFor(queueIsEmpty, DRAIN_DEADLINE_MS);

    expect(await usdBalanceOfV1()).toBe('89.70');
    const { rows } = await database.pool.query('SELECT count(*)::int AS count FROM ledger_entry');
    expect(rows[0].count).toBe(2);
  });
});
