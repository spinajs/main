# React to authentication events

Every login, failed code, throttle refusal, token use and impersonation becomes an `AuthnEvent`. Register an `AuthnEventListener` to act on them: mail a user about a sign-in from a new network, feed a security monitor, count logins. The example sends that new-network mail.

## When to use

- Security notifications: a new sign-in, a password change, a disabled second factor.
- Forwarding failed logins and `throttle.block` events to a SIEM.
- Metrics and login history.

## What you need

- Packages: `@spinajs/authn`, `@spinajs/di`.
- The listener module imported before the app boots: `AuthnAudit` lists the listeners when it resolves.
- To keep a record of every event, also install [`@spinajs/audit-authn`](../../../packages/audit-authn/README.md). `@spinajs/authn` records nothing by itself.

## Steps

1. Extend `AuthnEventListener` and register it with `@Injectable(AuthnEventListener)`.
2. In `on(e)`, filter by `e.type` and `e.outcome`, then act. A full login raises one `login` success, after the second factor when there is one.
3. Keep `on` fast: a login waits for its listeners, each up to `authn.audit.listenerTimeoutMs` (2000 ms by default). Hand slow work to a queue.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { AuthnEventListener } from '@spinajs/authn';
import type { AuthnEvent, IdentityRef } from '@spinajs/authn';

export abstract class KnownNetworks {
  /** Stores the address and answers whether the identity had signed in from it before. */
  abstract remember(id: IdentityRef, ip: string): Promise<boolean>;
}

export abstract class SecurityMail {
  /** Queues the mail; the listener does not wait for delivery. */
  abstract queueNewSignIn(id: IdentityRef, ip: string, at: Date): Promise<void>;
}

@Injectable(AuthnEventListener)
export class NewNetworkSignInMail extends AuthnEventListener {
  @Autoinject(KnownNetworks)
  protected Networks: KnownNetworks;

  @Autoinject(SecurityMail)
  protected Mail: SecurityMail;

  async on(e: AuthnEvent): Promise<void> {
    if (e.type !== 'login' || e.outcome !== 'success' || !e.identity || !e.ip) return;
    if (!(await this.Networks.remember(e.identity, e.ip))) await this.Mail.queueNewSignIn(e.identity, e.ip, e.at);
  }
}
```

4. Test a listener without a container: `AuthnAudit.over(listeners, options)` delivers events the way the registered `AuthnAudit` does.

```ts sample
import { AuthnAudit, AuthnEventListener } from '@spinajs/authn';
import type { AuthnEvent } from '@spinajs/authn';

class RecordingListener extends AuthnEventListener {
  public readonly events: AuthnEvent[] = [];

  async on(e: AuthnEvent): Promise<void> {
    this.events.push(e);
  }
}

async function main() {
  const recorder = new RecordingListener();
  const audit = AuthnAudit.over([recorder], { listenerTimeoutMs: 500 });
  await audit.publishIn({ now: new Date('2026-12-01T08:00:00Z'), ip: '203.0.113.7' }, { type: 'login', outcome: 'failure', reason: 'invalid_credentials' });
  console.log(recorder.events.map((e) => `${e.type} ${e.outcome} ${e.reason} ${e.ip}`));
  // [ 'login failure invalid_credentials 203.0.113.7' ]
}

void main();
```

## How it works

- Every emitter (the core services and the `authn-*` packages) publishes through `AuthnAudit`. It makes one deep-frozen copy of the event and hands it to every `AuthnEventListener` of the container and its ancestors, concurrently, each call bounded by `authn.audit.listenerTimeoutMs`.
- A listener that throws or times out is logged on the `authn-audit` log by class name and event type, and the operation goes on, unless the listener is blocking.
- The success `token.use` and `key.use` events are published detached: a request authenticated by a token never waits for a listener.
- Events carry the identity, the strategy, the real failure `reason`, `ip`, `userAgent` and the hashed session handle. They never carry passwords, tokens, codes or raw session ids.

See [Audit events](../06-audit-events.md) for every event type and delivery mode.

## Variations

- **A listener the operation must not go on without.** Override the `blocking` getter to answer `true`. A success event then goes to it first; when it throws or times out, the login is refused with `AuthnListenerFailed` (503) and its session revoked. See [Blocking listeners](../06-audit-events.md#blocking-listeners).
- **A login history in a table.** Install `@spinajs/audit-authn` and point `audit.authn.trail` at a table trail. See [Recording](../06-audit-events.md#recording).
- **Signed webhooks.** `@spinajs/authn-http` ships `WebhookAuthnEventListener`, which POSTs each event to `authn.webhooks`; see [Webhooks](../../authn-http/20-webhooks.md).
- **Buffered writes.** Implement `flush()`: `AuthnAudit.settled()` and container disposal await it, so a shutdown does not drop the buffer. Implement `ready()` to check a setting at boot.
- **A ready-made recorder for tests.** `@spinajs/authn-testing` has fakes and a recording listener; see [Fakes](../../authn-testing/01-fakes.md).

## Pitfalls

- **Sending `reason` to the client.** It tells which accounts exist. Read it in listeners only.
- **Reading a listener right after a token request in a test.** The `token.use` success is detached. `await audit.settled()` first.
- **Relying on order between listeners.** They run concurrently; no listener may expect another to have run.
- **A second event bus for login facts.** Register a listener instead; `AuthnAudit` already delivers every event.

## See also

- [Audit events](../06-audit-events.md)
- [Add login rules with action hooks](05-add-login-rules.md): to refuse a login instead of reacting to it
- [`@spinajs/users`](../../users/README.md): `QueueAuthnEventListener` re-emits events as user queue events
