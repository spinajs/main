# Connect to Amazon SQS, and to LocalStack in development

Send jobs and events of `@spinajs/queue` to Amazon SQS queues and consume them in a worker, with one configuration that talks to AWS in production and to a local LocalStack container in development. In AWS the client takes its credentials from the SDK default chain; locally it points at LocalStack with dummy keys.

## When to use

- Your app runs in AWS and its background jobs or events should go through SQS.
- Developers and CI need the same queues without an AWS account.
- You want to choose the credentials (role, profile, static keys) without code changes.

## What you need

- Packages: `@spinajs/queue`, `@spinajs/queue-sqs-transport`.
- The queues. The transport does **not** create queues or dead-letter queues: create them in AWS (console, CloudFormation, Terraform) and, locally, with the setup script in step 4.
- In AWS, a role or user allowed `sqs:SendMessage` on the queues it sends to and `sqs:ReceiveMessage` and `sqs:DeleteMessage` on the queues it consumes. The full list: [IAM actions](../03-consuming-messages.md#iam-actions).
- Job tracking set up for jobs, as in [Run a background job](../../queue/recipes/01-run-a-background-job.md#what-you-need).

## Steps

1. Import `@spinajs/queue-sqs-transport` once at startup, so `SqsQueueClient` registers in DI.
2. Add a connection with `service: 'SqsQueueClient'` and route each message type to its queue URL in `queue.routing`. Leave `options.credentials` unset in AWS: the SDK default chain finds the instance role, ECS task role, IRSA, profile or `AWS_*` variables.
3. Read the endpoint and the queue URL base from the environment. With `SQS_ENDPOINT` set, the same configuration talks to LocalStack, which takes any key pair.
4. Locally, start LocalStack and create the queues with the AWS SDK.
5. Emit from the app and consume in the worker through `QueueService`, as with any transport.

```ts sample
import '@spinajs/queue-sqs-transport';
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { Job, QueueJob, QueueService } from '@spinajs/queue';

// unset in AWS; http://localhost:4566 with LocalStack
const endpoint = process.env.SQS_ENDPOINT;
const queueBase = process.env.SQS_QUEUE_BASE ?? 'https://sqs.eu-central-1.amazonaws.com/123456789012';

// config/queue.ts
export const config = {
  queue: {
    default: 'sqs',
    routing: {
      ResizeImageJob: `${queueBase}/image-resize`,
    },
    connections: [
      {
        service: 'SqsQueueClient',
        name: 'sqs',
        options: {
          region: process.env.AWS_REGION ?? 'eu-central-1',
          endpoint,
          credentials: endpoint ? { accessKeyId: 'test', secretAccessKey: 'test' } : undefined,
          // a short long-poll lets a local worker stop fast
          waitTimeSeconds: endpoint ? 1 : 20,
          visibilityTimeout: 120,
        },
      },
    ],
  },
};

@Job()
export class ResizeImageJob extends QueueJob {
  public ImageId: string;

  public async execute() {
    return { thumbnail: `${this.ImageId}-320.webp` };
  }
}

export async function requestResize(imageId: string) {
  return ResizeImageJob.emit({ ImageId: imageId });
}

export async function startWorker() {
  // before the queue service, so that the database closes after the last jobs
  await DI.resolve(Orm);
  const queue = await DI.resolve(QueueService);
  await queue.consume(ResizeImageJob);

  process.once('SIGTERM', async () => {
    await queue.dispose();
  });
}
```

Start LocalStack with SQS only (the same image the package's own tests use):

```sh
docker run -d -p 4566:4566 -e SERVICES=sqs localstack/localstack
```

Then create the queue and its dead-letter queue once. This script uses `@aws-sdk/client-sqs` directly, the SDK the transport wraps:

```ts sample
import { CreateQueueCommand, GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';

const sqs = new SQSClient({
  region: 'eu-central-1',
  endpoint: 'http://localhost:4566',
  credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
});

async function createQueue(name: string, attributes: Record<string, string> = {}): Promise<string> {
  const { QueueUrl } = await sqs.send(new CreateQueueCommand({ QueueName: name, Attributes: attributes }));
  if (!QueueUrl) throw new Error(`no URL for ${name}`);
  return QueueUrl;
}

export async function createLocalQueues() {
  const dlqUrl = await createQueue('image-resize-dlq');
  const { Attributes } = await sqs.send(new GetQueueAttributesCommand({ QueueUrl: dlqUrl, AttributeNames: ['QueueArn'] }));

  const url = await createQueue('image-resize', {
    VisibilityTimeout: '120',
    RedrivePolicy: JSON.stringify({ deadLetterTargetArn: Attributes?.QueueArn, maxReceiveCount: 5 }),
  });
  console.log(`image-resize: ${url}`);
}
```

Set `SQS_QUEUE_BASE` to the part of the printed URL before the queue name.

## How it works

- `DefaultQueueService` builds one client per `queue.connections` entry: DI finds the `QueueClient` registration whose class name is `service`, and `@PerInstanceCheck()` keeps one `SqsQueueClient` per connection `name`.
- `resolve()` builds one `SQSClient` from `region`, `endpoint` and `credentials` and makes no AWS call. A wrong region, key or URL shows up on the first `emit()` (a rejected promise) or as receive errors in the worker's log, not at boot.
- `emit()` sends the message as JSON to every queue URL its route names. `consume()` starts one long-poll loop per queue URL; a message is deleted when the handler resolves.
- `dispose()` stops the loops, waits for a running handler and its delete (at most `shutdownTimeout`), and destroys the `SQSClient`.

Every connection key, with its default: [SQS connection](../01-sqs-connection.md#configuration). The body and attributes of a sent message: [Publishing messages](../02-publishing-messages.md).

## Variations

- **Two AWS regions or accounts.** Add a second connection and route a message type to it with `{ connection, channel }`:

  ```ts
  routing: {
    SyncUsCrmJob: { connection: 'sqs-us', channel: 'https://sqs.us-east-1.amazonaws.com/123456789012/crm-sync' },
  },
  connections: [
    { service: 'SqsQueueClient', name: 'sqs', options: { region: 'eu-central-1' } },
    { service: 'SqsQueueClient', name: 'sqs-us', options: { region: 'us-east-1' } },
  ],
  ```

- **A catch-all queue.** `defaultQueueChannel` (jobs) and `defaultTopicChannel` (events) on the connection take the messages `queue.routing` does not name, with a `No routing for event <Name> found` warning on each emit.
- **Credentials from a secret store.** Override `resolve()` in a subclass and build the `SQSClient` with a credential provider: [Rotate credentials from a secret store](../04-extending-the-sqs-client.md#rotate-credentials-from-a-secret-store).
- **Read a queue another system writes.** `QueueService.get('sqs').subscribe('<queue URL>', handler)` takes a raw URL; the body must be a JSON object. See [Read a queue written by another system](../03-consuming-messages.md#read-a-queue-written-by-another-system).

## Pitfalls

- **A missing `import '@spinajs/queue-sqs-transport'`** fails `QueueService` with `ServiceNotFound` for `SqsQueueClient`.
- **There is no `options.queueUrl`.** Put URLs in `queue.routing`, `defaultQueueChannel` or `defaultTopicChannel`.
- **`options.credentials` takes a static key pair only** (`accessKeyId`, `secretAccessKey`). For temporary credentials, leave it unset and let the SDK chain find them.
- **A message type with no URL fails `consume()`** with `InvalidArgument` (`No SQS queue URL for <Name> ...`). A URL that is set but wrong is not caught: the loop logs `SQS receive error` and backs off up to `receiveErrorBackoffMaxMs`, forever.
- **Two job types on one queue URL share one poll loop.** A second `consume()` on the URL handles only its own type, but a message nobody consumes is deleted unread. Give each job type its own queue.
- **`visibilityTimeout` shorter than the handler** makes SQS hand the message to another worker while the first still runs. Set it above `maxMessages` times the slowest handler.

## See also

- [SQS connection](../01-sqs-connection.md)
- [Consuming messages](../03-consuming-messages.md)
- [Connections and routing](../../queue/02-connections-and-routing.md)
- [Run a background job and track its progress](../../queue/recipes/01-run-a-background-job.md)
- [Retry and dead-letter failed SQS messages](03-retry-and-dead-letter.md)
