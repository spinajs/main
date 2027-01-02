# Reject a replayed webhook delivery

A signed webhook proves who sent it, not that it is new: anyone who captured one delivery can send it again. `NonceStore.claim()` answers "is this the first time I see this value?" across every app instance, and `DbNonceStore` keeps the answer in `authn_nonce` until the value expires. The same store guards OIDC `state` values and JWS `jti` claims.

## When to use

- A payment provider, a Git host or a partner system calls your endpoint with signed deliveries that carry an id and a timestamp.
- You accept other single-use values that expire: one-time request ids, signed download URLs with a nonce.
- The app runs on several instances, so an in-memory set of seen ids would let a replay through on another instance.

## What you need

- Packages: `@spinajs/authn-orm`, `@spinajs/authn`, and the database setup of [Keep authentication state in your SQL database](01-store-authentication-data-in-your-database.md).
- The sender's signing secret, and the delivery id and send time it signs.

## Steps

1. Verify the signature first. A claim made before that would let a forger use up the id of a real delivery that is still on its way.
2. Refuse a delivery outside the accepted window. A claim whose `expiresAt` is already past always succeeds, so the window check is what keeps old deliveries out.
3. Claim a key built from a prefix and the delivery id, valid until the window closes. Keys are at most 160 characters, so hash ids you do not control.

```ts sample
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { NonceStore } from '@spinajs/authn/contracts';
import { DI } from '@spinajs/di';

const WINDOW_MS = 5 * 60 * 1000;
const CLOCK_SKEW_MS = 30 * 1000;

export interface WebhookDelivery {
  id: string;
  sentAt: Date;
  body: string;
  /** Hex HMAC-SHA256; what the sender signs is its own choice, here id, time and body. */
  signature: string;
}

export type Admission = 'accept' | 'bad-signature' | 'outside-window' | 'replay';

function signedBy(secret: string, d: WebhookDelivery): boolean {
  const expected = createHmac('sha256', secret).update(`${d.id}.${d.sentAt.getTime()}.${d.body}`).digest();
  const given = Buffer.from(d.signature, 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export async function admitDelivery(provider: string, secret: string, d: WebhookDelivery, now = new Date()): Promise<Admission> {
  if (!signedBy(secret, d)) return 'bad-signature';

  const expiresAt = new Date(d.sentAt.getTime() + WINDOW_MS);
  if (expiresAt <= now || d.sentAt.getTime() > now.getTime() + CLOCK_SKEW_MS) return 'outside-window';

  const key = `webhook:${provider}:${createHash('sha256').update(d.id).digest('base64url')}`;
  const nonces = await DI.resolve(NonceStore);
  return (await nonces.claim(key, expiresAt, now)) ? 'accept' : 'replay';
}
```

4. Process only an `accept`. Answer a `replay` with a success status if the sender retries on errors, so it stops sending the same delivery.

## How it works

1. `claim` inserts the key with its `expiresAt`. The primary key on `k` decides: the first insert across all instances wins and resolves `true`.
2. On a duplicate, it takes over the row only when the earlier claim has expired (`expires_at <= now`), then resolves `true`. A live row resolves `false`.
3. Time comes from the `now` you pass, never from SQL, so tests can fix it.
4. Expired rows stay until a purge, which runs on every 64th claim of the instance, at most 500 rows; the nightly job of [recipe 01](01-store-authentication-data-in-your-database.md) empties the rest.

Every step is described in [Nonce store](../04-nonce-store.md).

## Variations

- **Unit tests without a database.** `MemoryNonceStore` of `@spinajs/authn/nonces` has the same `claim`, in one process: `DI.register(MemoryNonceStore).as(NonceStore)`. See [Run OIDC callback tests without a database](../04-nonce-store.md#run-oidc-callback-tests-without-a-database).
- **Alert on replays.** Subclass `DbNonceStore`, log when `super.claim()` resolves `false`, and register it under `NonceStore`; see [Nonce store: custom implementation](../04-nonce-store.md#nonce-store-custom-implementation).
- **Signed requests from your own clients.** `@spinajs/authn-keys` already claims JWS `jti` values and HTTP signature nonces through this store; see [JWS assertions](../../authn-keys/05-jws-assertions.md) before you build your own.

## Pitfalls

- **Claiming before the signature check.** Anyone could then send forged deliveries with real ids and make the genuine ones look like replays.
- **A window shorter than the sender's retries.** After `expiresAt` the same key can be claimed again. Keep `WINDOW_MS` at least as long as the time you accept a delivery for, and refuse anything older.
- **A claim is final.** There is no unclaim: when processing fails after an `accept`, a retry of the same delivery is a `replay` while the claim is live. Record the delivery before you process it, or make the processing safe to resume.
- **Raw ids from outside.** A key over 160 characters throws `InvalidArgument`. On MySQL and MSSQL the default collations ignore case, so ids that differ only in case collide. Hashing the id, as above, avoids both.
- **Mixing kinds in one table.** OIDC uses `oidc-state:`, authn-keys `jti:` and `sig:`. Prefix your keys (`webhook:<provider>:`) so they never meet.

## See also

- [Nonce store](../04-nonce-store.md)
- [Models and schema](../07-models-and-schema.md#authn_nonce)
- [Confirm an action with a single-use link](02-confirm-an-action-with-a-single-use-link.md)
