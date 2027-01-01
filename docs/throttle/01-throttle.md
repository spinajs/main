# Throttle

`Throttle` applies per-key backoff by **flow** over pluggable storage. Flow rules say which key kinds gate an attempt, which are only counted, and what a success lowers or clears; a `ThrottleStore` keeps the rows. See [Throttle stores](03-throttle-stores.md) for where the rows live. Like [`KeyedBackoff`](02-keyed-backoff.md), it never locks a key: a key only waits longer.

Use it for login, MFA, password reset and similar flows where several keys (account, IP, account+IP) take part in one decision.

## How it works

1. `new Throttle({ flows, store, keyId?, name? })` copies and deep-freezes `flows`, and checks that every `onSuccess.lower` kind is a gate of its flow.
2. `attempt(keys, flow, nowMs)`:
   1. Checks `flow` is known and `nowMs` is finite.
   2. Turns each key whose kind is in `gates` into a gate `{ id: keyId(flow, key), backoff }`, de-duplicated.
   3. Turns each key whose kind is in `counted` into an id, dropping ids that are already gates.
   4. Calls `store.attempt(flow, gates, counted, nowMs)` and returns its verdict.
3. `peek(keys, flow, nowMs)` builds the gates and calls `store.peek`; it counts nothing.
4. `succeed(keys, flow, nowMs)` returns at once for a flow without `onSuccess`. Otherwise it builds each `lower` rule (`targets` from the `kind` keys, `by` from the `by` keys), the `clear` ids, and makes **one** `store.succeed` call, even when no key matched.

Keys are `{ kind: string; value: string }`. Kinds a flow does not name are ignored, so you can pass the same key list to every flow.

```mermaid
sequenceDiagram
  participant App
  participant Throttle
  participant Store as MemoryThrottleStore
  participant Table as KeyedBackoff (per flow)
  App->>Throttle: attempt(keys, 'login', now)
  Throttle->>Throttle: rules('login'), gates, counted ids via keyId
  Throttle->>Store: attempt('login', gates, counted, now)
  Store->>Table: sweep other flows
  Store->>Table: attempt(gates, counted, now)
  Table-->>App: { allowed } or { allowed: false, retryAfterSeconds }
  App->>Throttle: succeed(keys, 'login', now)
  Throttle->>Store: succeed('login', lower, clear, now)
  Store->>Table: lower targets, release(), delete clear ids
```

### What `onSuccess.lower` is for

A shared key such as the IP gates many accounts. When one account logs in successfully, you want to forget **that account's** failures on the IP, not everyone's. Count an `account-ip` key per attempt, then on success lower the `ip` row by what `account-ip` counted:

```ts
onSuccess: { lower: [{ kind: 'ip', by: 'account-ip' }], clear: ['account', 'account-ip'] }
```

The `by` rows are consumed (deleted). Each target is lowered by the largest count among its `by` rows, never their sum. `MemoryThrottleStore` subtracts only `by` rows created after the target row, since older ones counted attempts the target never saw.

### Keys for IPv6 clients

One IPv6 client usually owns a whole /64, so keying on the full address gives it a fresh row per address. Build `ip` keys with [`throttleIp(ip, v6Prefix)`](../util/17-http-and-network-helpers.md#a-throttle-key-for-a-client-address) of `@spinajs/util`; `Throttle` does not call it.

## Configuration

### `ThrottleOptions`

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `flows` | `Record<string, ThrottleFlowRules>` | required | | Rules per flow name |
| `store` | `Pick<ThrottleStore, 'attempt' \| 'peek' \| 'succeed'>` | required | the injected store, or one of your own | Keeps the rows |
| `keyId` | `(flow, key) => string` | `` `${flow}\|${kind}\|${value}` `` | | Maps a key to the id the store sees. It must include the flow |
| `name` | `string` | `'Throttle'` | | Prefix of error messages |

### `ThrottleFlowRules`

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `gates` | `Record<string, BackoffParams>` | required | | Kinds that can refuse an attempt, each with `{ free, baseDelayMs, maxDelayMs }` |
| `counted` | `string[]` | `[]` | | Kinds counted without gating, for `lower` |
| `onSuccess.lower` | `{ kind, by }[]` | none | `kind` must be in `gates` | Lower each `kind` row by what the `by` rows counted, in order |
| `onSuccess.clear` | `string[]` | none | | Kinds whose rows a success deletes, after `lower` |

```ts
const throttle = new Throttle({
  flows: {
    login: { gates: { account: ACCOUNT, ip: IP }, counted: ['account-ip'], onSuccess: { lower: [{ kind: 'ip', by: 'account-ip' }], clear: ['account', 'account-ip'] } },
    reset: { gates: { account: { free: 1, baseDelayMs: 60_000, maxDelayMs: 60_000 } } },
  },
  store: this.Store, // @AutoinjectNamedService('throttle.service', ThrottleStore, THROTTLE_STORE)
});
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `ThrottleStore` | Picked by `throttle.service` | `MemoryThrottleStore` | Your own | See [Throttle stores](03-throttle-stores.md) |
| `Throttle` | Not registered; built with `new` by the service that owns the flows | `Throttle` | | Construct it once, in the `resolve()` of a singleton |

## Important behaviour

- Every argument is checked before the store is called: an unknown flow, a non-finite `nowMs`, or a non-string `value` of a key the operation uses throws `InvalidArgument`. A key of an ignored kind may carry anything.
- A kind inherited from `Object.prototype` (eg. `toString`) is never treated as a gate.
- Editing the `flows` object after construction changes nothing: the throttle keeps a frozen copy.
- An id that is both a gate and counted is a gate.
- `peek` answers `clean: true` when no live row holds a gate: a success has nothing to lower or clear then, and `succeed` may be skipped.
- `succeed` calls the store even when no key matched, because a store may end a full-table refusal there (`MemoryThrottleStore` calls `release()`).
- `MemoryThrottleStore.peek` ignores a full table; only `attempt` refuses for capacity.

## Best practices

- Give every flow a name that is unique in the application, such as `customer-login`. All users of a store share its rows: a second service with a flow `login` adds to the same counts, and its success lowers them.
- Give every flow its own rules; one table per flow means a flood on sign-up cannot evict login rows.
- Pass `nowMs` from one clock read per request, so `attempt` and a later `succeed` agree.
- Call `succeed` only after the whole flow succeeded (password and MFA), and `attempt` before you verify the credential, so a refused attempt costs no hashing.
- In a cluster use a shared store; `MemoryThrottleStore` limits each instance separately.

## Patterns and antipatterns

```ts
// Don't: clearing the IP on success lets an attacker reset the IP counter with one valid account
onSuccess: { clear: ['account', 'ip'] }

// Do: lower the IP only by this account's attempts
counted: ['account-ip'],
onSuccess: { lower: [{ kind: 'ip', by: 'account-ip' }], clear: ['account', 'account-ip'] }
```

## Examples

[Slow down password guessing per account and IP](recipes/01-slow-down-password-guessing.md) builds a login service on `Throttle`, step by step.

## Related

- [Keyed backoff](02-keyed-backoff.md): the per-flow table inside `MemoryThrottleStore`.
- [Throttle stores](03-throttle-stores.md): which store is used, the contract, a shared store.
- [`@spinajs/authn`](../authn/README.md): `MemoryAuthnThrottle` and `StoreAuthnThrottle` build their flows on `Throttle`.
