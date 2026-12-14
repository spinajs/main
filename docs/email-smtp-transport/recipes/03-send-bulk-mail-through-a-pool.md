# Send bulk mail through a connection pool with a rate limit

Reuse a few open SMTP connections for a large batch instead of a new connection per mail, and cap how many mails per time window reach the provider. Both are nodemailer pool options in the connection's `options`; the sender's timeout and retry settings must be tuned to match.

## When to use

- A newsletter, a monthly statement run or a digest sends hundreds or thousands of mails at once.
- The provider limits messages per second or per minute and answers with errors or throttling above it.
- A connection per mail (TCP, TLS and login each time) makes the batch slow.

## What you need

- Packages: `@spinajs/email`, `@spinajs/email-smtp-transport`, `@spinajs/util` for `_concurrent`
- The provider's send limit, for example 100 mails per minute.
- A separate connection entry for bulk mail, so transactional mail does not wait behind the batch. See [Separate transactional and bulk connections](../01-smtp-connection.md#separate-transactional-and-bulk-connections).

## Steps

1. Configure a pooled connection. `rateLimit` mails per `rateDelta` milliseconds is the cap; set `resilience.timeout` above `rateDelta`, because a mail that waits for the next window is still inside its send attempt.

```ts sample
// config/email.ts in your app
const config = {
  email: {
    connections: [
      {
        service: 'EmailSenderSmtp',
        name: 'newsletter',
        host: 'bulk.smtp.example.com',
        port: 587,
        user: process.env.BULK_SMTP_USER,
        password: process.env.BULK_SMTP_PASSWORD,
        defaults: { mailFrom: 'Example News <news@example.com>' },
        options: {
          requireTLS: true,
          pool: true,
          maxConnections: 3,
          maxMessages: 100,
          rateDelta: 60000,
          rateLimit: 100,
        },
        resilience: { retries: 0, timeout: 90000 },
      },
    ],
  },
};

export default config;
```

2. Send the batch with at most `maxConnections` mails in flight. `_concurrent` from `@spinajs/util` runs three sends at a time; each recipient gets a mail of their own, and one failure does not stop the rest.

```ts sample
import '@spinajs/email-smtp-transport';
import { DI } from '@spinajs/di';
import { EmailService } from '@spinajs/email';
import { _concurrent } from '@spinajs/util';

export async function sendNewsletter(recipients: string[], issue: string): Promise<string[]> {
  const emails = await DI.resolve(EmailService);
  const failed: string[] = [];

  const sendOne = async (to: string): Promise<void> => {
    try {
      await emails.send({
        connection: 'newsletter',
        to: [to],
        subject: `Example News: ${issue}`,
        text: `This month in Example News: ${issue}.`,
        tag: 'newsletter',
      });
    } catch {
      failed.push(to);
    }
  };

  await _concurrent(sendOne, 3)(recipients);

  return failed;
}
```

The returned addresses are the ones to retry later or report. `EmailService` has already logged each failure.

## How it works

- `pool: true` makes nodemailer create a pooled transport. It keeps up to `maxConnections` connections open (default 5) and closes each after `maxMessages` mails (default 100), opening a new one when needed.
- With `rateLimit` set, the pool hands out at most `rateLimit` mails per `rateDelta` milliseconds (default 1000) over all its connections. Further mails wait in the pool's queue until the window ends. Without `rateLimit` there is no cap.
- The sender wraps every `Transporter.sendMail()` in its retry and timeout pipeline. The wait in the pool's queue happens inside that call, so it counts against `resilience.timeout`.
- `verify()` at boot opens one extra connection outside the pool, checks the login and closes it, as on a connection without a pool.
- The package never closes the transporter: the pooled sockets stay open until the process exits.

Details: [Send resilience](../03-send-resilience.md) and [Raw nodemailer options](../01-smtp-connection.md#raw-nodemailer-options).

## Variations

- **Send the batch in the background.** Queue each mail with `sendDeferred()` and let the `email-server` worker send it; the pool and its rate limit then live in the worker process. See [Send email in the background](../../email/recipes/02-send-in-the-background.md).
- **No cap, only fewer handshakes**: leave out `rateDelta` and `rateLimit` and keep `pool: true`.
- **A larger batch per connection**: raise `maxMessages` if the provider allows more mails per session.

## Pitfalls

- **A mail that waits longer than `resilience.timeout` fails, but may still go out.** The timeout does not take the mail out of nodemailer's queue, so a retry, in-process or by the queue, can send it twice. Keep `timeout` above `rateDelta` plus the time of one send, `retries: 0`, and no more sends in flight than `maxConnections`.
- **Do not start the whole batch with `Promise.all(recipients.map(...))`.** Every mail then waits in the pool's queue at once, and the late ones run into the timeout.
- **The limit counts per transporter.** It covers one connection entry in one process; two worker processes with the same entry send up to twice `rateLimit` per window. Divide the provider's limit by the number of processes.
- **`rateLimit` counts mails, not recipients.** A mail with 50 addresses in `bcc` counts once, while the provider may count 50.

## See also

- [SMTP connection](../01-smtp-connection.md)
- [Send resilience](../03-send-resilience.md)
- [Async combinators](../../util/04-async-combinators.md): `_concurrent`, `_batch` and `_sequence`.
- [Send through a mail provider over TLS](01-send-through-a-provider-over-tls.md)
