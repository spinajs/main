# Extending the Redis store

`RedisSessionStore` is a plain DI service: you can pick another store by name, subclass it and override any public or protected method, build the Redis connection yourself, or swap the expiration strategy it applies. Use this page when the defaults of [Redis session store](01-redis-session-store.md) do not fit: audit logging, connection tuning, a custom session lifetime.

## How it works

1. `@Injectable(SessionProvider)` registers a class under the `SessionProvider` token and as itself, when its module is imported. `RedisSessionStore` and each of your subclasses are separate registrations.
2. `DefaultSessionIssuer` resolves its store with `@AutoinjectService('authn.session', SessionProvider)`: the container reads `authn.session.service` and builds the registered `SessionProvider` with that class name. See [Config-selected services](../configuration/08-config-selected-services.md#autoinjectservice).
3. The store is a singleton, cached by its concrete class name. `DI.resolve(RedisSessionStore)` and the issuer get the same instance when `authn.session.service` is `'RedisSessionStore'`; with a subclass selected, resolve the subclass instead.
4. On the first resolve the container injects `Log` (`@Logger('redis-session-store')`), `Connection` (`RedisSessionConnection`) and `Expiration` (`@AutoinjectService('authn.session.expiration', SessionExpirationProvider)`, from `SessionProvider`), then awaits `resolve()`.
5. `RedisSessionConnection` reads `authn.session.redis`, opens the client with `createClient()` and logs its errors. The methods of the store use that client as `this.Client`. The public ones run their body through `run()`, which strips ioredis's command arguments from the errors they throw.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.service` | `string` | `'MemorySessionStore'` | Class name of any registered `SessionProvider` | Selects the store, including your subclass |
| `authn.session.redis` | `RedisOptions` | not set: `{}` | ioredis options | The options of `RedisSessionConnection`, passed to `new Redis()` |
| `authn.session.expiration.service` | `string` | `'SlidingCappedExpiration'` | Class name of any registered `SessionExpirationProvider` | Selects the expiration strategy |

```ts
export default {
  authn: {
    session: {
      service: 'AuditedRedisSessionStore',
      expiration: { service: 'ShiftExpiration', ttl: 30 },
      // Sentinel needs no code: ioredis reads it from the options.
      redis: { sentinels: [{ host: 'sentinel-1', port: 26379 }, { host: 'sentinel-2', port: 26379 }], name: 'sessions', keyPrefix: 'shop:' },
    },
  },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Session store | `SessionProvider`, singleton, chosen by class name from `authn.session.service` | `MemorySessionStore` | `RedisSessionStore`, `DbSessionStore`, `DynamoDbSessionProvider` | Name another store in config; subclass `RedisSessionStore`; or extend `SessionProvider` and implement its abstract methods (see [Writing a session store](../authn-session/05-writing-a-session-store.md)) |
| Store behaviour | Methods of `RedisSessionStore` | This package | Your subclass | Override public and protected methods; call `super` to keep the guarantees |
| Redis connection | `RedisSessionConnection`, singleton | `new Redis()` with the options of `authn.session.redis` | Your subclass | `container.register(MyConnection).as(RedisSessionConnection)`; override `dispose()` too when the client is shared |
| Key layout | `sessionKey(id)`, `indexKey(role, ref)`, `externalIndexKey(key)`, `tenantIndexKey(tenant)` | `session:<id>`, `session:<role>:<principalKey>`, `session:external:<key>`, `session:tenant:<tenant>` | `authn.session.redis.keyPrefix` | Prefer `keyPrefix`; overriding the methods is [limited](#key-layout-sessionkey-and-indexkey) |
| Expiration strategy | `SessionExpirationProvider`, resolved by name from `authn.session.expiration.service` | `SlidingCappedExpiration` | `AbsoluteExpiration`, `SlidingExpiration` | Register a class with `@Injectable(SessionExpirationProvider)` and name it in config |

### Session store: subclass `RedisSessionStore`

Subclass to add behaviour around the shipped operations: audit logs, metrics, extra keys. Decorate the subclass with `@Injectable(SessionProvider)`, import its module before the issuer is first resolved, and set `authn.session.service` to its class name.

Overridable members:

| Member | Visibility | Use it to |
| --- | --- | --- |
| `resolve()`, `dispose()` | public | Add boot or shutdown steps; call `super` |
| `restore`, `save`, `touch`, `delete`, `deleteBySubject`, `listBySubject`, `deleteByExternalKey`, `deleteByTenant`, `truncate` | public | Wrap the `SessionProvider` contract; call `super` to keep the atomicity and race handling. An override of `touch` passes the second argument on: `super.touch(session, only)` |
| `sessionKey()`, `indexKey()`, `externalIndexKey()`, `tenantIndexKey()`, `indexSetsOf()`, `keyPatterns()` | protected | Change key names, which sets a row joins, or the patterns `truncate()` scans |
| `toSession()`, `expirationOf()`, `instant()`, `creationOf()`, `hasReadableCreation()` | protected | Read another stored shape; keep returning `null` for a value without a readable `Subject`, and an expired session for one whose `Impersonator`, `ExternalKey` or `Tenant` cannot be read |
| `revoke()` | protected | End every session of a set you added in `indexSetsOf()`: `return this.run(() => this.revoke([{ key, role }]))`, with the `role` you gave it there. It works in batches, repeats until no new id shows up and answers the number of live sessions ended |
| `lookup()`, `prune()`, `expireAt()` | protected | Low-level helpers the operations share |
| `run()` | protected | Run the body of a method you add that calls `this.Client`: `return this.run(async () => { … })`. It removes ioredis's `command` (session keys, stored values, the `AUTH` password) from the error it rethrows |
| `Log`, `Connection`, `Client`, `Expiration` | protected fields | The logger, the `RedisSessionConnection` (its `transaction()` runs a `MULTI`), its ioredis client, the expiration strategy |

The example below writes an audit line for every mass revocation (ban, password reset, "sign out everywhere"):

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';
import { SessionProvider } from '@spinajs/authn-session';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { RedisSessionStore } from '@spinajs/session-provider-redis';
import _ from 'lodash';

@Injectable(SessionProvider)
export class AuditedRedisSessionStore extends RedisSessionStore {
  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    const count = await super.deleteBySubject(subject, opts);
    this.Log.info({ type: subject.type, id: subject.id, count, impersonations: opts?.includeImpersonations === true }, 'Revoked ${count} sessions of ${type}:${id}');
    return count;
  }
}

export class AppConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();
    this.Config = _.merge(this.Config, {
      authn: { session: { service: 'AuditedRedisSessionStore', redis: { host: 'redis.internal', keyPrefix: 'shop:' } } },
    });
  }
}
```

### Redis connection: `RedisSessionConnection`

Plain options such as TLS, Sentinel, `connectionName` or `maxRetriesPerRequest` need no code: put them in `authn.session.redis`. Subclass `RedisSessionConnection` for what a configuration file cannot hold, for example a retry function. Override `clientOptions()` to change the options, or `createClient(url, options)` to build the client yourself. Register the subclass before the store is first resolved:

```ts sample
import { DI, Injectable, Singleton } from '@spinajs/di';
import type { RedisConnectionOptions } from '@spinajs/redis';
import { RedisSessionConnection } from '@spinajs/session-provider-redis';

@Singleton()
@Injectable()
export class PatientSessionConnection extends RedisSessionConnection {
  protected clientOptions(): RedisConnectionOptions {
    return { ...super.clientOptions(), retryStrategy: (times: number) => Math.min(times * 200, 5000) };
  }
}

DI.register(PatientSessionConnection).as(RedisSessionConnection);
```

In 3.x this hook was `createClient()` of the store. The compiler reports an old `createClient()` only when it uses `this.RedisConfig`; any other still compiles, but nothing calls it: move it.

`createClient()` returns a `Redis`; an ioredis `Cluster` does not fit, and the store's `MULTI` and `SCAN` calls do not work across Cluster slots.

### Key layout: `sessionKey()` and `indexKey()`

Use `authn.session.redis.keyPrefix` to separate applications, tenants or environments in one Redis. It applies to every command, the Lua script, `SCAN` and `truncate()`.

`truncate()` scans `keyPatterns()`, which calls each key method with `*` in place of the id, `{ type: '*', id: '*' }` for `indexKey()`. Overriding the key methods is safe as long as those are valid glob patterns for your layout; override `keyPatterns()` when they are not. The patterns go without `keyPrefix`: `truncate()` puts it in front, with its glob characters escaped.

```ts
// Works with truncate(), but a prefix is simpler:
protected sessionKey(sessionId: string): string {
  return `tenant-a:sess:${sessionId}`;
}

// Prefer: one prefix for every key the store owns.
export default { authn: { session: { redis: { keyPrefix: 'tenant-a:' } } } };
```

### Expiration strategy: `SessionExpirationProvider`

The store calls `Expiration.initial(session)` in `save()` when a session has no `Expiration`, and `Expiration.renew(row)` in `touch()` for an active session, where `row` is the STORED row with the caller's `Data` (or the one entry `only` names): a strategy that reads `Creation` or `Expiration` sees the stored values, never the ones the caller's session carries. The result also sets the Redis TTL (`PEXPIREAT`); `undefined` means the session never expires and the key gets no TTL.

Register a class with `@Injectable(SessionExpirationProvider)` and set `authn.session.expiration.service` to its class name. The example ends every session at the end of the shift it started in, with a 30-minute idle timeout before that:

```ts sample
import { DateTime } from 'luxon';
import { Injectable } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { SessionExpirationProvider } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';

/** Select with `authn.session.expiration: { service: 'ShiftExpiration', ttl: 30, shiftEndHour: 18 }`. */
@Injectable(SessionExpirationProvider)
export class ShiftExpiration extends SessionExpirationProvider {
  @Config('authn.session.expiration.ttl', { defaultValue: 30 })
  protected Ttl!: number;

  @Config('authn.session.expiration.shiftEndHour', { defaultValue: 18 })
  protected ShiftEndHour!: number;

  public initial(session: ISession): DateTime | undefined {
    return this.renew(session);
  }

  public renew(session: ISession): DateTime | undefined {
    const idle = DateTime.now().plus({ minutes: this.Ttl });
    let shiftEnd = session.Creation.set({ hour: this.ShiftEndHour, minute: 0, second: 0, millisecond: 0 });
    if (shiftEnd <= session.Creation) {
      shiftEnd = shiftEnd.plus({ days: 1 });
    }
    return idle < shiftEnd ? idle : shiftEnd;
  }
}
```

A pending (pre-MFA) session never reaches the strategy on `touch()`, and must carry its own `Expiration` on `save()`; see [Redis session store](01-redis-session-store.md#save-savesession).

## Important behaviour

- **Register before the first resolve.** The issuer picks its store once, when it is built. A subclass imported after that is never used.
- **The class name is the selector.** `authn.session.service` must equal the subclass's class name exactly.
- **Two registrations, one selected.** Importing `@spinajs/session-provider-redis` always registers `RedisSessionStore`; it stays unused when config names your subclass.
- **The connection closes its client.** A client shared with other code is closed with it; override `dispose()` of the connection when you hand in a shared client.
- **Overrides must keep the contract** of `SessionProvider`: `restore` returns `null` for expired rows, `touch` never re-creates a deleted row, `delete` returns `true` only for the call that removed the key. Calling `super` keeps these.

## Best practices

- Wrap with `super` calls instead of reimplementing `touch()` or `deleteBySubject()`; their compare-and-set and repeat-until-stable loops are what make revocation safe under races.
- Keep `createClient()` of the connection free of `await` and I/O; it is synchronous and runs inside `resolve()`.
- Give a custom expiration strategy its settings under `authn.session.expiration`, next to the shipped `ttl`, so one config block describes the session lifetime.

## Examples

### Count deleted sessions in a metrics registry

```ts sample
import { Injectable } from '@spinajs/di';
import { SessionProvider } from '@spinajs/authn-session';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { RedisSessionStore } from '@spinajs/session-provider-redis';

export const deletedSessions = { total: 0 };

/** Select with `authn.session.service: 'MeteredRedisSessionStore'`. */
@Injectable(SessionProvider)
export class MeteredRedisSessionStore extends RedisSessionStore {
  public async delete(sessionId: string): Promise<boolean> {
    const deleted = await super.delete(sessionId);
    if (deleted) {
      deletedSessions.total++;
    }
    return deleted;
  }

  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    const count = await super.deleteBySubject(subject, opts);
    deletedSessions.total += count;
    return count;
  }
}
```

`deleteBySubject()` deletes through its own `MULTI`, not through `delete()`, so each session is counted once. `restore()` calls `delete()` for an expired row, so that cleanup is counted too.

## Related

- [Redis session store](01-redis-session-store.md): the operations these overrides wrap.
- [Config-selected services](../configuration/08-config-selected-services.md): how `@AutoinjectService` resolves the store and the strategy by name.
- [Lifetimes](../di/04-lifetimes.md): why the store is one instance per container.
- [`@spinajs/authn` sessions](../authn-session/README.md): the `SessionProvider` contract every store implements.
