# Run background jobs with BullMQ

Run a BullMQ `Worker` inside a SpinaJS service and resolve each job's handler from the container by the job's name. Handlers get injection like any other service; the worker starts when the service resolves and closes on shutdown.

## When to use

- The team already runs Redis and BullMQ, or needs BullMQ features such as flows, rate-limited queues or its dashboard tools.
- Prefer [`@spinajs/queue`](../queue/README.md) when you want broker choice (AMQP, SQS, STOMP, in-process), job tracking in the database and the transactional outbox: it is the framework's own queue and needs no glue.

## What you need

- Packages: `bullmq`, and a Redis server.
- The Redis connection in the configuration:

  ```ts
  export default {
    bullmq: { connection: { host: process.env.REDIS_HOST ?? 'localhost', port: 6379 } },
  };
  ```

## Steps

1. A base class for handlers. A handler's class name is the job name it handles.

   ```ts sample title="src/jobs/job-handler.ts"
   import type { Job } from 'bullmq';

   export abstract class JobHandler<T = unknown> {
     public abstract handle(job: Job<T>): Promise<unknown>;
   }
   ```

   ```ts sample title="src/jobs/send-welcome-email.ts"
   import { Injectable } from '@spinajs/di';
   import type { Job } from 'bullmq';
   import { JobHandler } from './job-handler.js';

   export interface WelcomeEmail {
     userId: number;
   }

   @Injectable(JobHandler)
   export class SendWelcomeEmail extends JobHandler<WelcomeEmail> {
     public async handle(job: Job<WelcomeEmail>): Promise<void> {
       await job.updateProgress(50);
       // send the mail for job.data.userId
     }
   }
   ```

2. A service that owns the worker. The processor looks the handler up by `job.name`; an unknown name fails the job.

   ```ts sample title="src/jobs/worker.ts"
   import { Config } from '@spinajs/configuration';
   import { AsyncService, DI, Singleton } from '@spinajs/di';
   import { ConnectionOptions, Worker } from 'bullmq';
   import { JobHandler } from './job-handler.js';

   @Singleton()
   export class JobWorker extends AsyncService {
     @Config('bullmq.connection')
     protected Connection: ConnectionOptions;

     protected Worker: Worker;

     public async resolve(): Promise<void> {
       this.Worker = new Worker(
         'jobs',
         async (job) => {
           const handler = await DI.RootContainer.resolveNamed(JobHandler, job.name);
           return handler.handle(job);
         },
         { connection: this.Connection, concurrency: 5 },
       );
       await this.Worker.waitUntilReady();
       await super.resolve();
     }

     public async dispose(): Promise<void> {
       await this.Worker.close();
     }
   }
   ```

3. A service that adds jobs, injected where the work starts.

   ```ts sample title="src/jobs/jobs.ts"
   import { Config } from '@spinajs/configuration';
   import { AsyncService, Singleton } from '@spinajs/di';
   import { ConnectionOptions, Queue } from 'bullmq';
   import type { WelcomeEmail } from './send-welcome-email.js';

   @Singleton()
   export class Jobs extends AsyncService {
     @Config('bullmq.connection')
     protected Connection: ConnectionOptions;

     protected Queue: Queue;

     public async resolve(): Promise<void> {
       this.Queue = new Queue('jobs', { connection: this.Connection });
       await super.resolve();
     }

     public async welcome(data: WelcomeEmail): Promise<string | undefined> {
       const job = await this.Queue.add('SendWelcomeEmail', data, { attempts: 3, backoff: { type: 'exponential', delay: 1000 } });
       return job.id;
     }

     public async dispose(): Promise<void> {
       await this.Queue.close();
     }
   }
   ```

4. Start the worker in the process that runs jobs, after the configuration: `await DI.resolve(JobWorker);`. Import the handler modules before the first job arrives, so `resolveNamed` finds them.

## How it works

- `resolveNamed(JobHandler, name)` finds the registration under `JobHandler` whose class name equals `name`, and resolves it with its lifetime and injections.
- A handler that throws fails the attempt; BullMQ retries it with the job's `attempts` and `backoff`.
- `DI.dispose()` on shutdown calls `dispose()` on both services: `Worker.close()` waits for the running jobs, `Queue.close()` closes the producer's connection.

## Variations

- **Separate worker processes.** Resolve `JobWorker` only in the worker's entry; the API process resolves `Jobs` and never `JobWorker`.
- **One worker per queue.** Give each queue its own worker service and handler base class when queues need different concurrency.
- **Typed job names.** Keep a map of job name to data type and type `welcome()`-style methods from it, so a producer cannot add a job no handler takes.

## Pitfalls

- **Job names are class names.** Renaming a handler class orphans the jobs already queued under the old name; they fail with `ServiceNotFound`.
- **Do not share one Redis connection object between a `Worker` and a `Queue`.** Pass connection options, as above, so each opens its own; a worker's blocking connection cannot serve other commands.
- **Handlers run outside a request.** There is no principal or request context; pass the ids the job needs in `job.data`.

## See also

- [Named services](../di/07-named-services.md): `resolveNamed` and `getRegisteredNames`.
- [Service lifecycle](../di/10-service-lifecycle.md).
- [`@spinajs/queue`](../queue/README.md): the framework's own queue.
- [Integrations](README.md).
