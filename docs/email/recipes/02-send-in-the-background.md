# Send email in the background

Put the mail on a queue with `sendDeferred()` and return at once; a separate worker process sends it with queue-level retries, and an `EmailSendFailed` event tells you when a mail is finally lost. An SMTP outage then delays mail instead of failing requests.

## When to use

- The request should not wait for the SMTP server: sign-up welcomes, order confirmations, notifications.
- A mail must go out later or on a schedule: a reminder in three days, a monthly report.
- Lost mail must raise an alert instead of disappearing in a log.

## What you need

- Packages: `@spinajs/email`, `@spinajs/queue`, a queue transport such as [`@spinajs/queue-stomp-transport`](../../queue-stomp-transport/README.md), and a mail transport such as `@spinajs/email-smtp-transport` in the worker.
- A working `send()` setup, see [Send a templated email with attachments](01-send-a-templated-email.md).
- A broker both the app and the worker reach.
- A database for the worker: an ORM driver such as `@spinajs/orm-mysql`, a connection named `queue` (or an alias of that name) and the migrations of `@spinajs/queue` applied with `npx spinajs migrate-up`. The queue keeps a row per job there, see [Job tracking](../../queue/03-job-tracking.md#configuration).

## Steps

1. Route the email job and its two events to a real queue connection. The package ships all three routed to `email-queue-black-hole`, which drops every message.

```ts sample
const config = {
  queue: {
    routing: {
      EmailSend: { connection: 'mail-broker' },
      EmailSent: { connection: 'mail-broker' },
      EmailSendFailed: { connection: 'mail-broker' },
    },
    connections: [
      {
        name: 'mail-broker',
        service: 'StompQueueClient',
        host: 'ws://broker.internal:61614/ws',
        defaultQueueChannel: '/queue/email-jobs',
        defaultTopicChannel: '/topic/email-events',
        defaultQueueDeadLetterChannel: '/queue/email-jobs-dlq',
      },
    ],
  },
  email: {
    retry: { count: 5 },
  },
};

export default config;
```

2. Queue the mail. `sendDeferred()` returns the `EmailSend` job as soon as the queue accepted it. Set `tag` and `emailId`: the failure event carries no body, so they are how you find the mail later.

```ts sample
import { DI } from '@spinajs/di';
import { EmailSend, EmailService } from '@spinajs/email';

export async function queueOrderConfirmation(customer: string, orderNo: string): Promise<EmailSend> {
  const emails = await DI.resolve(EmailService);

  return emails.sendDeferred({
    connection: 'main',
    to: [customer],
    subject: `Order ${orderNo} confirmed`,
    template: 'order-confirmed.mjml',
    model: { OrderNo: orderNo },
    tag: 'orders',
    emailId: `order-confirmed-${orderNo}`,
  });
}
```

3. Run the worker as its own process, next to the app. `processDeferredEmails()` consumes `EmailSend` jobs and sends each one through the normal `send()` pipeline. The open broker connection keeps the process running.

```ts sample title="src/mail-worker.ts"
import '@spinajs/email-smtp-transport';
import '@spinajs/orm-mysql';
import '@spinajs/queue-stomp-transport';
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';
import { fsService } from '@spinajs/fs';
import { Orm } from '@spinajs/orm';

async function main(): Promise<void> {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);

  // every delivered job is tracked in `queue_jobs`
  await DI.resolve(Orm);
  // the senders look up `email.templateFs` when EmailService resolves
  await DI.resolve(fsService);

  const emails = await DI.resolve(EmailService);
  await emails.processDeferredEmails();
}

void main();
```

4. Alert when a mail is lost. `EmailSendFailed` is emitted once per mail, after its last attempt.

```ts sample
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { EmailSendFailed } from '@spinajs/email';

export async function alertOnLostMail(alert: (message: string) => Promise<void>): Promise<void> {
  const queue = await DI.resolve(QueueService);

  await queue.consume<EmailSendFailed>(EmailSendFailed, async (failed) => {
    await alert(`Mail ${failed.EmailId ?? failed.Subject} (${failed.Tag ?? 'untagged'}) lost after ${failed.Attempt}/${failed.MaxAttempts} attempts: ${failed.Error}`);
  });
}
```

## How it works

```mermaid
sequenceDiagram
  participant App
  participant Service as EmailService
  participant Queue as QueueService
  participant Worker as mail worker
  App->>Service: sendDeferred(email)
  Service->>Queue: emit(EmailSend)
  Service-->>App: EmailSend
  Worker->>Queue: consume(EmailSend)
  Queue->>Worker: EmailSend.execute()
  Worker->>Service: send(job)
  alt sent
    Service->>Queue: emit(EmailSent)
  else last attempt failed
    Worker->>Queue: emit(EmailSendFailed)
  end
```

- `sendDeferred()` copies the mail onto an `EmailSend` job and sets its `RetryCount` from `email.retryCount`, else `email.retry.count`, else `3`.
- In the worker, `EmailSend.execute()` calls `emailSend(this)`: redirect, attachment reads, metrics and the `EmailSent` event all work as for a direct send.
- A failed run is retried by the queue. Only the final failure emits `EmailSendFailed`, with the job id, the attempt count and the error message.
- `EmailSend` is `@Job({ runAs: 'initiator' })`: with [`@spinajs/authz-queue`](../../authz-queue/01-job-authorization.md) the worker reads attachments as the principal that queued the mail.

Details: [Deferred sending](../04-deferred-sending.md).

## Variations

- **Send later** with `schedule: { delay }`. Whether a schedule is honoured depends on the queue transport, see [`@spinajs/queue`](../../queue/README.md).

```ts sample
import { EmailSend, emailDeferred } from '@spinajs/email';

export async function scheduleTrialReminder(address: string): Promise<EmailSend> {
  return emailDeferred({
    connection: 'main',
    to: [address],
    subject: 'Your trial ends in three days',
    template: 'trial-reminder.mjml',
    tag: 'trial',
    emailId: `trial-reminder-${address}`,
    retryCount: 1,
    schedule: { delay: 3 * 24 * 60 * 60 * 1000 },
  });
}
```

- **A monthly report**: queue a new mail from a [scheduled task](../04-deferred-sending.md#send-a-monthly-usage-report). `schedule: { cron }` works only on a transport that repeats messages.
- **Run the worker from the shell** instead of your own file: `spinajs email-server`. List the mail transport, the queue transport and the ORM driver in `system.cli.imports`, see [CLI commands](../09-cli-commands.md#email-server).
- **Fewer retries for mail that is worthless late**, eg. a sign-in code: set `retryCount` per mail, or send it with `send()`.

## Pitfalls

- **Without routing, deferred mail is dropped silently.** `sendDeferred()` resolves, the black-hole queue discards the job, and nothing is sent.
- **A mail with `redact` values is refused** with `InvalidOperation`, because the whole mail sits on the queue. Send such mail with `send()`, see [Send a mail that carries a token or code](03-send-a-mail-with-secrets.md).
- **Two retry layers multiply.** The SMTP transport retries one send in-process (`resilience.retries`); the queue retries the whole job after that. Keep the product of both reasonable.
- **A mail queued without a principal runs unattended.** On a guarded filesystem its attachments are refused on delivery, and the refusal is retried like any failure.
- **A worker without the ORM sends nothing.** `processDeferredEmails()` starts the ORM, and rejects when the driver is not imported or a migration is pending. Without a `queue` connection or alias each job fails on its `queue_jobs` row before the mail is sent, and ends in the dead letter queue.
- **The worker needs the mail transport and the template filesystem.** It sends the mail, so import `@spinajs/email-smtp-transport` and configure `email.connections` and `fs` there too.

## See also

- [Deferred sending](../04-deferred-sending.md)
- [`@spinajs/queue`: connections and routing](../../queue/02-connections-and-routing.md)
- [Send a templated email with attachments](01-send-a-templated-email.md)
