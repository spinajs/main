# Mail delivery

Reset and invite mails leave `LocalPasswordResetService` as an `AuthnMailRequest`: who the mail is for, its purpose, the secret lifetime and when it was asked for. No secret is in it. `AuthnMailRequests` gives it to an `AuthnMailDispatcher`, and `AuthnMailDelivery.deliver()` issues the secret and sends the mail through the `PasswordMailer` in one step, when the request is delivered.

`authn.local.mail.delivery` names the dispatcher, by its class name:

| Value | Imported from | Where `deliver()` runs | Retries |
| --- | --- | --- | --- |
| `'QueueAuthnMailDispatcher'` | `@spinajs/authn-local/queue` | in the queue consumer that runs `AuthnMailJob` | the queue's job retries |
| `'InlineAuthnMailDispatcher'` | `@spinajs/authn-local` | in this process, after the caller has its answer | none |

Without the setting the queue delivers once `@spinajs/authn-local/queue` is imported, and the process itself otherwise. `@spinajs/users` imports it.

## How it works

1. `requestReset()` counts the request against the throttle and answers `accepted`. The login lookup and the status check run afterwards, as deferred work, so known and unknown logins answer alike (A11, SR-04). An unknown or ineligible login dispatches nothing.
2. `invite()` and `expire()` (with `cause: 'aged'` or `sendReset: true`) dispatch in the call. `invite()` returns once the request is dispatched, not when the mail is sent.
3. Without a registered `PasswordMailer` nothing is dispatched: a warning is logged and the event records `no_mailer`.
4. The dispatcher gets `{ identity, purpose, ttlSeconds, requestedAt, lang? }`. `requestedAt` is the real clock, not `ctx.now`.
5. `deliver(request)`:
   - answers `false` and issues nothing when `requestedAt + ttlSeconds` has passed (a job that sat in the queue too long), when no `PasswordMailer` is registered, or when `IdentityStore.display()` gives no `email` (for `email-change`: when `IdentityAddressChange.pending()` names no address any more);
   - otherwise issues the secret with `SecretStore.issue()`, which voids the older secret of the same purpose;
   - reads the address again: when it changed meanwhile, it redeems the new secret, logs a warning and answers `false`, so no link goes to an address the identity left;
   - calls `PasswordMailer.send()` at once.

### Queue delivery

`QueueAuthnMailDispatcher.dispatch()` emits an `AuthnMailJob` through `QueueService`. The job carries only:

| Field | Type | Meaning |
| --- | --- | --- |
| `identityType`, `identityId` | `string` | The identity. |
| `purpose` | `'reset' \| 'invite' \| 'verify' \| 'code' \| 'account-exists' \| 'email-change'` | Which mail. |
| `ttlSeconds` | `number` | Lifetime of the secret the job will issue. |
| `requestedAt` | `string` | ISO 8601 time of the request. |
| `lang` | `string`, optional | Template language. |

`AuthnMailJob` is a `@Job({ runAs: 'system' })`. `execute()` resolves `AuthnMailDelivery` from the root container, as the queue builds a job outside any container, and calls `deliver()`. It answers `{ result: false }` for a dropped request. A retry of a failed job issues a fresh secret, so only the link of the last delivered mail works.

```mermaid
sequenceDiagram
  participant U as Caller
  participant S as LocalPasswordResetService
  participant Q as QueueService
  participant W as Queue consumer
  participant D as AuthnMailDelivery
  participant M as PasswordMailer
  U->>S: requestReset(login)
  S-->>U: accepted
  Note over S: deferred: findByLogin, status
  S->>Q: emit AuthnMailJob (no secret)
  W->>D: AuthnMailJob.execute() -> deliver(request)
  D->>D: SecretStore.issue()
  D->>M: send(mail) at once
```

### Who registers the dispatcher

Each dispatcher registers itself when its module is imported, and `AuthnMailRequests` takes the one that `authn.local.mail.delivery` names when it is built. A name that nobody registered stops the services that mail with `InvalidOption`, which lists the registered names. So does a missing setting in an application that registered a dispatcher of its own.

Outside development and test, `QueueAuthnMailDispatcher` refuses to start when `queue.routing.AuthnMailJob` (or `queue.default`, without a route) names a connection that `queue.connections` does not define, or one served by `BlackHoleQueueClient`: building the `PasswordService` fails with `InvalidOption` naming `queue.routing.AuthnMailJob`.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.local.mail.delivery` | `string` | unset: `'QueueAuthnMailDispatcher'` once `@spinajs/authn-local/queue` is imported, else `'InlineAuthnMailDispatcher'` | the name of a registered `AuthnMailDispatcher` | How reset and invite mails are delivered. |
| `queue.routing.AuthnMailJob` | routing option | `{ connection: 'authn-mail' }` | a connection name | Connection the job goes to. |
| `queue.connections` (entry `authn-mail`) | connection | `BlackHoleQueueClient` | any queue client | Shipped so the app boots; it drops every job. Replace it with a real connection. |
| `system.dirs.jobs` | `string[]` | the package's `lib/queue` | directory paths | Where a consumer finds `AuthnMailJob`. |

```ts
// config/queue.ts in your app
export default {
  queue: {
    connections: [
      { name: 'authn-mail', service: 'StompQueueClient', host: 'ws://mq.internal:61614/ws', defaultQueueChannel: '/queue/authn-mail' },
    ],
  },
};
```

## Running the consumer

Any process that resolves `QueueService` can consume the job; it needs the same `IdentityStore`, `SecretStore` and `PasswordMailer` as the web process.

```ts sample
import { DI } from '@spinajs/di';
import { QueueService } from '@spinajs/queue';
import { AuthnMailJob } from '@spinajs/authn-local/queue';

export async function consumeAuthnMails(): Promise<void> {
  const queue = await DI.resolve(QueueService);
  await queue.consume(AuthnMailJob);
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Dispatcher | `AuthnMailDispatcher`, `@AutoinjectNamedService('authn.local.mail.delivery')` of `AuthnMailRequests`, set when that is built; the shipped ones one per container | see the setting | `QueueAuthnMailDispatcher`, `InlineAuthnMailDispatcher`, your own | `@Injectable(AuthnMailDispatcher)` on your class, imported before `PasswordService` is first resolved, and its name in `authn.local.mail.delivery`. |

A custom dispatcher must keep the request as it is: it holds no secret, and must not gain one. `drain()` resolves when everything dispatched so far has been delivered or handed on.

## Important behaviour

- **No secret waits anywhere.** The queue holds the identity and the purpose; the secret is issued when the job runs (SR-09). For the same reason the mail of [`inviteLink()`](06-reset-and-invite.md#invitelinkid-ctx--actor-mail-), whose secret exists already, skips the dispatcher and is sent in the call. `EmailService.sendDeferred()` refuses a mail with secrets for the same reason.
- **A stale job is dropped**, not sent: past `requestedAt + ttlSeconds` its link could not be redeemed anyway.
- **The shipped `authn-mail` connection is a black hole.** In development and test the mails vanish; set `authn.local.mail.delivery: 'InlineAuthnMailDispatcher'` there, or configure a real connection.
- **`AuthnMailRequests.drain()`** waits for the lookups that `requestReset()` and `requestCode()` defer, then for the dispatcher. `DI.dispose()` waits the same way, for at most 10 seconds together, so a server that stops this way sends the mails on their way. With `QueueAuthnMailDispatcher` resolve `QueueService` at startup, before the services of this package that mail (`PasswordService`, `PasswordResetService`, `AddressVerificationService`, `EmailCodeService`): services are disposed in reverse order, and a queue that is first used by a mail closes before the last request reaches it. Call it yourself at the end of a command or script of your own that sends an invite or requests a reset: with `InlineAuthnMailDispatcher` a process that exits earlier loses the mail. `authn:password-expire` and `rbac:user-create` do this.

## Related

- [Reset and invite](06-reset-and-invite.md): the flows that dispatch.
- [Password mailer](07-password-mailer.md): what `deliver()` calls.
- [`@spinajs/email` password mails](../email/08-password-mailer.md): the MJML templates the default mailer renders.
