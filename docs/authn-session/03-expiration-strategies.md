# Expiration strategies

An expiration strategy decides when a session dies: a fixed time after login (absolute timeout), a time after the last request (idle timeout), or both. Every store asks the same strategy, so a session expires at the same instant whichever store holds it. The shipped default, `SlidingCappedExpiration`, ends a session after 30 idle minutes or 8 hours after login, whichever comes first.

## How it works

The strategy is a `SessionExpirationProvider` with two methods. `SessionProvider` calls them; the issuer never does.

1. `SessionProvider.save()` of a row with no `Expiration` calls `applyInitialExpiration()`, which sets `Expiration = strategy.initial(row)`. A row that already has an `Expiration` is stored as is.
2. `SessionProvider.touch()` calls `applyRenewedExpiration()`, which sets `Expiration = strategy.renew(row)` for an active row. When the strategy renews to `undefined` but its `initial()` for the session is an instant, the store takes `initial()`: a finite strategy never renews a session into one that never expires. A pending row keeps its expiration. `touch` renews the STORED row: the caller's view supplies only `Data` (and the key and `State` it is matched on); its `Expiration` and `Creation` are never read. A pending session is never extended; `touch` answers `true` when the stored expiration changed. To set an expiration on purpose, `save` the session; to end it, revoke it.
3. `SessionProvider.restore()` answers `null` for a row whose `Expiration` is at or before now or is not a valid instant (an invalid luxon `DateTime`), and for a row whose `Creation` is not a valid instant. An active row with no `Expiration` never expires; a pending row with no `Expiration` counts as expired.

In steps 1 and 2 a strategy result that is not a valid instant, and any result for a row whose `Creation` is not a valid instant, is stored as the epoch (`1970-01-01T00:00:00Z`): a real instant that has passed, so every store writes it and reads the row back as expired. An `undefined` result of a row with a valid `Creation` stays `undefined` (never expires). Any other result that is not a valid luxon `DateTime` (`null`, a JS `Date`, a number) is stored as the epoch too; before 4.x a `null` result meant "never expires". Return `undefined` for a session that never expires.

When each step runs:

| Issuer call | Store call | Expiration |
| --- | --- | --- |
| `issue` (active) | `save` | `initial()` |
| `issue` (pending) | `save` | now + `authn.session.pendingTtlSeconds`, set by the issuer |
| `restore` of an active session (not peeking) | `touch`, only when last-seen or the expiry moves by `touchThresholdSeconds` | `renew()` |
| `set` | `touch` | `renew()` for an active session, unchanged for a pending one |
| `rotate` | `save` | copied from the old row |
| `elevate` | `save` | `initial()` of the now active row, with the original `Creation` |

### Shipped strategies

| Strategy | `initial()` | `renew()` | Use it for |
| --- | --- | --- | --- |
| `AbsoluteExpiration` | `Creation + ttl` | the current `Expiration`, unchanged | A hard lifetime with no idle timeout, for example kiosks or shared terminals |
| `SlidingExpiration` | now + `ttl` | now + `ttl` | An idle timeout only; an active user stays signed in indefinitely |
| `SlidingCappedExpiration` | the same as `renew()` | the earlier of now + `ttl` and `Creation + maxLifetime` | Idle timeout plus a hard lifetime (the default) |

All values are minutes.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.expiration.service` | string | `'SlidingCappedExpiration'` (shipped config; the schema has no default) | `AbsoluteExpiration`, `SlidingExpiration`, `SlidingCappedExpiration`, or the class name of your own registered `SessionExpirationProvider` | The strategy every store uses |
| `authn.session.expiration.ttl` | integer | `30` | 1 or more | Minutes: the idle timeout of the sliding strategies, the whole lifetime of `AbsoluteExpiration` |
| `authn.session.expiration.maxLifetime` | integer | `480` | 1 or more | Minutes from `Creation`: the cap of `SlidingCappedExpiration`. Other strategies ignore it |
| `authn.session.pendingTtlSeconds` | integer | `300` | 1 or more | Seconds: lifetime of a pending (pre-MFA) session, never extended |

```ts
authn: {
  session: {
    // An admin back office: 15 idle minutes, never longer than a working day.
    expiration: { service: 'SlidingCappedExpiration', ttl: 15, maxLifetime: 600 },
  },
},
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Expiration strategy | `SessionExpirationProvider`; each strategy registers with `@Injectable(SessionExpirationProvider)` on import, singleton. Every `SessionProvider` injects one with `@AutoinjectService('authn.session.expiration', SessionExpirationProvider)` into its protected `Expiration` | `SlidingCappedExpiration` | `AbsoluteExpiration`, `SlidingExpiration` | Register your subclass with `@Injectable(SessionExpirationProvider)` and name its class in `authn.session.expiration.service` |

`@AutoinjectService` passes the whole `authn.session.expiration` object to the strategy's constructor, so a strategy of your own can carry extra keys there. See [Config-selected services](../configuration/08-config-selected-services.md).

### `SessionExpirationProvider`: custom implementation

Write a strategy when the timeout depends on something other than a fixed number of minutes: a time of day, a tenant setting, the assurance level. Implement both methods; return `undefined` for a session that never expires. Import the module before the first store resolves.

```ts sample
import { DateTime } from 'luxon';
import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { SessionExpirationProvider } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';

/**
 * Store terminals: 20 idle minutes, and every session ends at closing time.
 * Select it with authn.session.expiration: { service: 'ClosingTimeExpiration', ttl: 20 }.
 */
@Injectable(SessionExpirationProvider)
export class ClosingTimeExpiration extends SessionExpirationProvider {
  @Config('authn.session.expiration.ttl')
  protected Ttl!: number;

  @Config('terminals.closingHour', { defaultValue: 21 })
  protected ClosingHour!: number;

  public initial(session: ISession): DateTime | undefined {
    return this.renew(session);
  }

  public renew(session: ISession): DateTime | undefined {
    const idle = DateTime.now().plus({ minutes: this.Ttl });
    const closing = session.Creation.set({ hour: this.ClosingHour, minute: 0, second: 0, millisecond: 0 });
    const cap = closing > session.Creation ? closing : closing.plus({ days: 1 });
    return idle < cap ? idle : cap;
  }
}
```

Keep settings of your own under a config path your app owns, as `terminals.closingHour` above: the `authn` schema describes only `service`, `ttl` and `maxLifetime` under `authn.session.expiration`.

## Important behaviour

- **Server-side only.** The cookie `@spinajs/authn-http` sends is a browser-session cookie with no `Max-Age`. The store enforces both timeouts; a browser that keeps the cookie gets `null` from `restore` once the row expired.
- **`initial()` keeps an old `Creation` in check.** `SlidingCappedExpiration.initial()` is capped like `renew()`, because `elevate` gives a row with an old `Creation` a fresh initial expiration.
- **`AbsoluteExpiration.renew()` changes nothing**, so `touch` reports no change. A `restore` then writes only to record the last-seen time, once per `touchThresholdSeconds`.
- **The issuer asks the strategy too.** Before it decides whether to `touch`, `DefaultSessionIssuer` calls `renew()` itself to see where the expiry would move. A strategy's `renew()` must therefore have no side effects.
- **Missing values expire at once.** A `ttl` or `maxLifetime` that is missing at runtime (set past the schema) makes `initial()` return `Creation` or earlier: the session is born expired instead of living forever. The same holds for a missing `pendingTtlSeconds`.
- **A pending row needs its own expiration.** `applyInitialExpiration()` throws `InvalidOperation('A pending session must carry its own expiration (authn.session.pendingTtlSeconds)')` for a pending row without one. A pending row that is already stored without one (written by older code or by hand) counts as expired: `isExpired()` answers `true`, so it is never restored, listed or elevated. One MFA code would otherwise turn it into an aal2 session at any later time.
- **Process clock.** The strategies and `SessionProvider.isExpired()` use `DateTime.now()` of the Node process, not the clock of a database. `isExpired()` is public: `DefaultSessionIssuer` judges a row with its store's `isExpired()`, so a store that overrides it is honoured by the issuer too.
- **An unreadable `Creation` ends the session.** A row whose `Creation` cannot be read (text no converter reads, a date past the JavaScript range; the db store gets it from the ORM as `null`) counts as expired under every strategy, also `SlidingExpiration`, which never needs `Creation`: `restore` answers `null` (the user signs in again), listings leave it out, `deleteBySubject` deletes it without counting it, and a `touch` of it either answers `false` without writing (memory, Redis: the stored row is already expired) or stores the epoch (db, DynamoDB). The helpers do not call the strategy for such a row, and the stores refuse it before the issuer would, so a strategy that reads `Creation` cannot throw on it. Before, a capped renewal or an absolute initial expiry over such a `Creation` produced an invalid `DateTime`, which `session-provider-db` wrote as SQL `NULL` and `session-provider-redis` as a missing expiry: a session that never expired. Only the helpers are covered: an application that calls a store's `save` itself with an invalid `Expiration` still gets "no expiry" from `session-provider-db` (and from `session-provider-redis` until it reads a present `null` expiry as passed) until that store's own fix.
- **Rotation keeps the deadline.** `rotate` copies `Expiration`, so a role switch never extends a session.

## Best practices

- Keep `SlidingCappedExpiration` for user-facing apps: `ttl` bounds an unattended screen, `maxLifetime` bounds a stolen cookie.
- Remember that `maxLifetime` also bounds impersonations: an impersonation ends once the original login is `maxLifetime` old ([Impersonation and the active role](../authn/11-impersonation-and-active-role.md)).
- Read config in a custom strategy with `@Config`, as the shipped ones do; do not cache a computed deadline in the strategy, which is a singleton shared by every store.

## Patterns and antipatterns

```ts
// Don't: SlidingExpiration alone lets a stolen cookie live as long as someone keeps using it
expiration: { service: 'SlidingExpiration', ttl: 30 },

// Do: cap the lifetime as well
expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
```

## Examples

### A kiosk that signs out after exactly 10 minutes

```ts
authn: {
  session: {
    expiration: { service: 'AbsoluteExpiration', ttl: 10 },
  },
},
```

Activity never extends the session: `renew()` keeps the instant set at login.

## Related

- [Session stores](04-session-stores.md): where `applyInitialExpiration`, `applyRenewedExpiration` and `isExpired` run.
- [Issuing and restoring sessions](01-issuing-and-restoring-sessions.md): which issuer calls save and touch.
- [Config-selected services](../configuration/08-config-selected-services.md): how the strategy is picked by name.
- [Injecting config values](../configuration/07-injecting-config-values.md): `@Config` in a custom strategy.
