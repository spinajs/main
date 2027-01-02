# Throttling

`AuthnThrottle` slows down guessing. It never locks an account: after a few free attempts, each key waits longer before the next one, up to a cap. It counts in the `ThrottleStore` of the application: the memory of one process, or with [`@spinajs/authn-orm`](../authn-orm/01-throttle.md) a database table that every instance shares.

The generic mechanics (`Throttle`, `ThrottleStore`, `KeyedBackoff`) are in [`@spinajs/throttle`](../throttle/README.md). This page covers the authn parts: key kinds, flows, configuration and DI.

`@RateLimit` or a flow? Use [`@RateLimit`](../http/18-throttling.md#per-route-limits-ratelimit) for a fixed window on one route: so many requests in so many seconds, each route with a count of its own. Use a flow of `AuthnThrottle` for a wait that grows with every attempt, that a success takes back, or that several routes share: the password reset, login code request, verification and token revocation routes count one address together in `reset`. Most authn routes have both, the window against volume and the flow against guessing.

## How it works

1. `DefaultAuthnService` builds the keys of an attempt (below) and picks the flow: `login`, `mfa` or `reauth`. `@spinajs/authn-local` uses `reset` for password resets, login code requests and address verification, and `mfa` for the codes it mails as a second factor, and `@spinajs/authn-http` uses `register` for self-service registration.
2. `attempt(keys, flow, ctx)` checks every gating key and counts the attempt in one step. It resolves `{ allowed: true }`, or `{ allowed: false, retryAfterSeconds }` with the longest delay among the gating keys. A refused attempt is counted nowhere.
3. `peek(keys, flow, ctx)` answers the same way and counts nothing. Per-request strategies count only their failures: the service peeks before verify and calls `attempt` after a failure. An allowed peek also says `clean`: `{ allowed: true, clean: true }` means no live row holds the keys, so a success has nothing to lower or clear and the service skips `succeed`. A token or key with no failures on record then writes nothing to the throttle.
4. `succeed(keys, flow)` applies the success rule (below).

### Backoff

After counted attempt `n` on a key, the next attempt waits `0` while `n < free`, and `min(baseDelayMs × 2^(n − free), maxDelayMs)` once `n ≥ free` (`backoffDelayMs`). So `free` attempts run with no wait, and the wait after attempt number `free` is `baseDelayMs`. A key with no counted attempt for `throttle.resetAfterSeconds` starts from zero. The server never sleeps: the caller gets `Retry-After`.

### Keys

| Kind | Gates | Params used |
| --- | --- | --- |
| `account` | When the flow has `account` params | The flow's `account` |
| `ip` | When the flow has `ip` params | The flow's `ip` |
| `global` | When `authn.throttle.global` is set | `global`, counted per flow |
| `account-ip` | Never; counted when the flow has `ip` | None |
| Other kinds | Ignored | None |

The id of a row is `authn.<flow>|<kind>|<value>`, so the counts stay apart from those of other services in the same store. Every store keeps an HMAC of it, so none holds a login or an address.

### Keys the service builds

For `login`, from each candidate strategy's `throttleKeys`:

- An `account` key of an interactive strategy becomes `login:<value>`. A per-request strategy's becomes `request:<value>|<ip>`, so failures sent from another address never delay the credential's owner.
- For each account key, when `ctx.ip` is set, the service adds `account-ip` = `<account key>|<ip>`. A strategy's own `account-ip` keys are dropped.
- The shared keys: `ip` (when `ctx.ip` is set) and `global` with value `login`, which counts only when `authn.throttle.global` is set.
- In all three keys that carry the address (`ip`, `account-ip` and a per-request `account`), an IPv6 address is replaced by its network, `<network>/<prefix>`, with the prefix from `http.throttle.ipv6Prefix` (the prefix `@RateLimit` and `http.throttle` count), 64 when it is unset: a client that owns a whole /64 cannot get a fresh row for each address. IPv4 and IPv4-mapped addresses are keyed whole. Audit events and `ClientIp` keep the full address. The `ip` key of every other call site is built the same way, through `AuthnThrottle.ipKey(ctx)` (null without an address): the `mfa` and `reauth` identity keys (`AuthnThrottle.identityKeys(id, ctx)`), the `reset` and `register` flows, token revocation, key login challenges, `POST /auth/verify` and `POST /auth/passkeys/challenge`.
- The attempt counts the union of every candidate's keys, once. `succeed` gets only the answering strategy's keys and the shared ones.

For `mfa` and `reauth`: `account` = the identity id, `account-ip` = `<identity id>|<ip>`, and `ip` when `ctx.ip` is set. A mailed second-factor code counts on the `mfa` keys when it is requested and again when it is verified, and a right code clears both.

### Success rule

| Flow | On success |
| --- | --- |
| `login`, `mfa`, `reauth` | Deletes the `account` and `account-ip` rows. Lowers the `ip` row by the attempts this account spent from this IP, never by more |
| `reset`, `register` | Clears nothing; only time does |

A login to your own account cannot clear failures spent on other accounts.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.throttle.login.account` | `BackoffParams` | `{ free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }` | `free` ≥ 0, `baseDelayMs` ≥ 1, `maxDelayMs` ≥ 1 | Per login name |
| `authn.throttle.login.ip` | `BackoffParams` | `{ free: 20, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | Per client IP |
| `authn.throttle.mfa.account` | `BackoffParams` | `{ free: 3, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | Per identity, second factor |
| `authn.throttle.mfa.ip` | `BackoffParams` | `{ free: 20, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | Per IP, second factor |
| `authn.throttle.reset.account` | `BackoffParams` | `{ free: 1, baseDelayMs: 60000, maxDelayMs: 3600000 }` | as above | Per account, reset requests |
| `authn.throttle.reset.ip` | `BackoffParams` | `{ free: 5, baseDelayMs: 10000, maxDelayMs: 900000 }` | as above | Per IP, reset requests |
| `authn.throttle.register.account` | `BackoffParams` | `{ free: 3, baseDelayMs: 60000, maxDelayMs: 3600000 }` | as above | Per registered address (`register:<email>`) |
| `authn.throttle.register.ip` | `BackoffParams` | `{ free: 10, baseDelayMs: 30000, maxDelayMs: 3600000 }` | as above | Per IP, registrations. Not shared with the `reset` flow |
| `authn.throttle.reauth.account` | `BackoffParams` | `{ free: 3, baseDelayMs: 1000, maxDelayMs: 300000 }` | as above | Per identity, re-authentication. No `ip` params |
| `authn.throttle.global` | `BackoffParams \| null` | `null` | as above | One key for all logins. Off by default: one attacker could slow every login |
| `http.throttle.ipv6Prefix` | `integer` | `64` | 16 to 128 | Prefix length that IPv6 clients are grouped by in every throttle `ip` key. A key of `@spinajs/http`, whose limits count the same networks. Without that package authn still reads it, but nothing checks the value |

The store is configured under `throttle`: `throttle.service` names it, `throttle.resetAfterSeconds` is the idle time after which a key starts from zero, and `throttle.maxRows` bounds the memory store. See [`@spinajs/throttle`](../throttle/README.md#configuration).

A field you leave out of a key keeps its default: `login: { ip: { free: 50 } }` changes `free` alone. `authn.throttle.global` and `authn.throttle.reauth.ip` have no defaults: set all three fields.

```ts
authn: {
  throttle: {
    login: { account: { free: 5, baseDelayMs: 1000, maxDelayMs: 60000 }, ip: { free: 20, baseDelayMs: 1000, maxDelayMs: 300000 } },
    global: null,
  },
}
```

An unknown key under `authn.throttle` fails the boot. So does a `baseDelayMs` of `0`, `null` or `false`, which would switch the delay off; to allow more attempts without a wait, raise `free`. The throttle reads the configuration once, when it is created.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Throttle | `AuthnThrottle`, one per container (`@PerChildInstance`) | `AuthnThrottle` itself | | Extend it and register the subclass with `@Injectable(AuthnThrottle)`: every service of the container gets it |
| Store | `ThrottleStore` of [`@spinajs/throttle`](../throttle/03-throttle-stores.md), picked by `throttle.service` | `MemoryThrottleStore` | `DbThrottleStore`, a store of your own | Register a `ThrottleStore`; see [Which store is used](../throttle/03-throttle-stores.md#which-store-is-used) |

The login, the IP throttle gate of `@spinajs/authn-http` and the strategy packages inject `AuthnThrottle`, so one container counts in one place. A store that cannot be chosen, or that refuses its configuration, fails the boot: the throttle never falls back to memory, where each instance would count apart.

### AuthnThrottle: custom implementation

To keep the counts somewhere else, write a [`ThrottleStore`](../throttle/03-throttle-stores.md#write-a-shared-store); the throttle and the rate limits use it both. Extend `AuthnThrottle` to change what an attempt does:

- Override `attempt`, `peek` or `succeed` and call `super`. `peek` answers `clean: false` when unsure, since a `clean: true` skips `succeed`. Ignore a kind without limits: the login always sends a `global` key, the same for everybody.
- Override `rules(params)` to change which keys a flow counts; it is called once, when the throttle is created, and names each flow `authn.<flow>`.

```ts sample
import { AuthnThrottle } from '@spinajs/authn/throttle';
import type { AuthnContext, ThrottleFlow, ThrottleKey } from '@spinajs/authn/contracts';
import { Injectable } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';

/** Reports every refused attempt. */
@Injectable(AuthnThrottle)
export class ReportingThrottle extends AuthnThrottle {
  @Logger('login-throttle')
  protected Log: Log;

  public override async attempt(keys: readonly ThrottleKey[], flow: ThrottleFlow, ctx: AuthnContext) {
    const verdict = await super.attempt(keys, flow, ctx);
    if (!verdict.allowed) this.Log.warn(`${flow}: refused for ${verdict.retryAfterSeconds}s`);
    return verdict;
  }
}
```

Import the module before the authentication service is resolved.

## Important behaviour

- Never a lock: the owner of an account waits at most `maxDelayMs` (60 s for `login.account`), however many failures others cause.
- An interactive attempt is counted before it is verified, with one atomic claim per key. Of N parallel attempts on a fresh key, exactly `free` are verified.
- Peek and count are two steps. A parallel burst of per-request failures is verified in full before the backoff applies. That is safe only for unguessable credentials.
- A refused attempt answers the same for known and unknown logins.
- `MemoryThrottleStore` evicts rows that delay nobody when a flow's table is full, oldest first. A row that is delaying is never evicted. When none can go, attempts that need a new row are refused, and a warning naming the flow goes to the `throttle` log.
- `ctx.now` must be a valid `Date`, or `attempt` and `peek` throw `InvalidArgument`. An unknown flow throws too.

## Best practices

- Behind a load balancer or with several instances, use a store that they share: `DbThrottleStore`, which [`@spinajs/authn-orm`](../authn-orm/01-throttle.md) brings. `MemoryThrottleStore` is for development, tests and a single instance.
- Set `http.trustProxy` or `authn.http.trustProxy` behind a proxy, not both. Without it every client has the proxy's address and shares one `ip` key. With `@spinajs/authn-http`, `authn.http.trustProxy` also feeds http's `RealIp`, so the authn keys and `@RateLimit` see the same client ([Client IP](../http/17-client-ip-and-trust-proxy.md#one-client-address-with-authn)).
- Leave `authn.throttle.global` off unless you accept that one attacker can slow every login.

## Related

- [Authentication flow](01-authentication-flow.md): when `attempt`, `peek` and `succeed` run.
- [Database throttle](../authn-orm/01-throttle.md): the login throttle over `DbThrottleStore` and its table.
- [`@spinajs/throttle`](../throttle/README.md): the mechanics, and the [contract of a store](../throttle/03-throttle-stores.md#the-contract).
