import { CreateQueueCommand, SQSClient } from '@aws-sdk/client-sqs';
import { LocalstackContainer } from '@testcontainers/localstack';

const LOCALSTACK_IMAGE = 'localstack/localstack:4.4.0';
const REGION = 'us-east-1';

export interface LocalSqs {
  endpoint: string;
  region: string;
  createQueue(name: string): Promise<string>;
  stop(): Promise<void>;
}

/**
 * Starts LocalStack with SQS. LocalStack accepts any credentials, so dummy ones are set for the
 * SDK's credential chain when none are configured.
 */
export async function startSqs(): Promise<LocalSqs> {
  process.env.AWS_ACCESS_KEY_ID ??= 'test';
  process.env.AWS_SECRET_ACCESS_KEY ??= 'test';
  const container = await new LocalstackContainer(LOCALSTACK_IMAGE)
    .withEnvironment({ SERVICES: 'sqs' })
    .start();
  const endpoint = container.getConnectionUri();
  const client = new SQSClient({ region: REGION, endpoint });
  return {
    endpoint,
    region: REGION,
    createQueue: async (name) => {
      const created = await client.send(new CreateQueueCommand({ QueueName: name }));
      if (!created.QueueUrl) {
        throw new Error(`LocalStack did not return a URL for queue ${name}`);
      }
      return created.QueueUrl;
    },
    stop: async () => {
      client.destroy();
      await container.stop();
    },
  };
}
