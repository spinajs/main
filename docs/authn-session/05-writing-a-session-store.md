# Writing a session store

Write a `SessionProvider` when sessions must live in a backend the shipped stores do not cover: a key-value service of your platform, another database, an existing session table. Subclass a shipped store instead when you only change part of its behaviour; each store package documents its hooks.

## How it works

1. Subclass `SessionProvider` and decorate the class with `@Injectable(SessionProvider)`.
2. Implement the eight abstract methods. Call the helpers of the base: the protected `applyInitialExpiration()` in `save` and `renewStored()` in `touch`, the public `isExpired()` on every read.
3. Serialize `Data` with [`encodeSessionData` / `decodeSessionData`](06-session-data-codec.md), so `Map`, `Set` and luxon `DateTime` values survive.
4. Import the module in the app entry and set `authn.session.service` to the class name.
5. `DefaultSessionIssuer` resolves the store when it is first built and calls it from then on.

The rules every store keeps (the issuer's guarantees depend on them):

| Method | Rule |
| --- | --- |
| `restore(sessionId)` | Missing or expired: `null`. Also `null` for a row whose `Data` does not decode: `decodeSessionData()` throws, and an error that leaves `restore` fails every request that sends the session. The shipped stores also answer `null` for a row without a readable `Subject` |
| `save(session)` | Upsert. Call `applyInitialExpiration()` only when `session.Expiration === undefined`; otherwise persist `Expiration` verbatim |
| `touch(session, only?)` | Update-only: when the stored row is gone, expired or in another `State` than `session`, write nothing and answer `false`. Otherwise renew the stored row: take only `Data` from `session`, call `applyRenewedExpiration()` on the stored row, write its `Expiration` and `Data`, and answer whether the expiration changed. A pending row keeps its `Expiration`. With `only`, take that one entry of `Data` and keep the stored value of every other one. Write only when the row still is what you read; `renewStored()` of the base does the rest, see [below](#important-behaviour) |
| `delete(sessionId)` | One atomic operation; `true` only for the call that removed the row |
| `deleteBySubject(subject, opts)` | Match with `belongsTo(session, subject, opts?.includeImpersonations)`: `Subject` (and `Impersonator` with `includeImpersonations: true`) by `type` and `id`; skip the `except` key; answer the number of live rows deleted. End also a session that gets a new id during the call: a store that reads page by page or key by key repeats until two passes in a row find nothing |
| `listBySubject(subject, opts)` | The same matching; live rows only |
| `deleteByExternalKey(externalKey)` | Delete every row whose `ExternalKey` equals it (back-channel logout), also one that gets a new id during the call; answer the number of live rows deleted. Reject an `externalKey` that is not text with `InvalidArgument`: a missing value would match every row without an external key. Persist `ExternalKey` in `save` and give it back in `restore` |
| `deleteByTenant(tenant)` | Not abstract: the base class rejects with `NotSupported`, which stops `DefaultSessionIssuer.revokeTenant`. Override it to delete every row whose `Tenant` equals it, in the same way, and answer the number of live rows deleted. Reject a `tenant` that is not text with `InvalidArgument`: a `null` handed to a query builder selects every row bound to no tenant. Persist `Tenant` in `save` and give it back in `restore` |
| `truncate()` | Delete every row |
| `checkConfiguration(booting)` | Optional. Throw to fail the boot when the store cannot run in this deployment; `DefaultSessionIssuer` forwards its own `checkConfiguration` here, and `DefaultAuthnService` calls it when it resolves |

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.service` | string | `'MemorySessionStore'` | your store's class name | Selects your store |
| `authn.session.<your key>` | any | | | The whole `authn.session` object is the store's constructor argument, so a store can read its own sub-object, as `authn.session.redis` does for `RedisSessionStore` |

```ts
authn: {
  session: {
    service: 'KvSessionStore',
  },
},
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Session store | `SessionProvider`, singleton, selected by `authn.session.service` | `MemorySessionStore` | `DbSessionStore`, `RedisSessionStore`, `DynamoDbSessionProvider` | `@Injectable(SessionProvider)` on your class, imported before the issuer is first resolved; name it in config |
| Row class | `UserSession`, `@NewInstance()` | `UserSession` | any object of the `ISession` shape | Build the rows `restore` returns with `new UserSession(partial)` |
| Data codec | functions `encodeSessionData`, `decodeSessionData` | | | Use them as they are; see [Session data codec](06-session-data-codec.md) |
| Owner matching | functions `belongsTo`, `refMatches`, `refFromKey` | | | Use them as they are, so every store revokes the same sessions. `belongsTo(session, subject, includeImpersonations?)` is the rule of `deleteBySubject` and `listBySubject`; `refMatches(a, b)` compares one ref and is `false` for a missing one; `refFromKey(key)` reads a ref stored as `principalKey` text and gives `undefined` for anything else |

### `SessionProvider`: custom implementation

A store over a key-value service. `KvClient` stands for your platform's client; register a concrete one with `DI.register(MyKvClient).as(KvClient)`.

```ts sample
import { DateTime } from 'luxon';
import { Autoinject, Injectable } from '@spinajs/di';
import { _check_arg, _is_string } from '@spinajs/util';
import type { IdentityRef } from '@spinajs/authn/contracts';
import { SessionProvider, UserSession, belongsTo, decodeSessionData, encodeSessionData } from '@spinajs/authn-session';
import type { ISession } from '@spinajs/authn-session';

/** The client of your key-value service. */
export abstract class KvClient {
  public abstract get(key: string): Promise<string | null>;
  public abstract set(key: string, value: string): Promise<void>;
  /** One atomic operation: writes `next` only when the key still holds `current`; true when it wrote. */
  public abstract replace(key: string, current: string, next: string): Promise<boolean>;
  /** True only when this call removed the key. */
  public abstract del(key: string): Promise<boolean>;
  public abstract keys(prefix: string): Promise<string[]>;
}

interface StoredRow {
  SessionId: string;
  Subject: IdentityRef;
  Impersonator?: IdentityRef;
  State: ISession['State'];
  Creation: number;
  Expiration?: number;
  Data: string;
  ExternalKey?: string;
  Tenant?: string;
}

const PREFIX = 'session:';

@Injectable(SessionProvider)
export class KvSessionStore extends SessionProvider {
  @Autoinject(KvClient)
  protected Kv!: KvClient;

  public async restore(sessionId: string): Promise<ISession | null> {
    const raw = await this.Kv.get(PREFIX + sessionId);
    return raw === null ? null : this.live(raw);
  }

  public async save(session: ISession): Promise<void> {
    if (session.Expiration === undefined) {
      this.applyInitialExpiration(session);
    }
    await this.Kv.set(PREFIX + session.SessionId, this.serialize(session));
  }

  public async touch(session: ISession, only?: string): Promise<boolean> {
    const key = PREFIX + session.SessionId;
    return this.renewStored(
      session,
      only,
      async () => {
        const raw = await this.Kv.get(key);
        const stored = raw === null ? null : this.live(raw);
        return raw === null || stored === null ? null : { raw, session: stored };
      },
      // Fails when the row was deleted or changed after the read, so a logout and a parallel set() both stay in force.
      (stored, next) => this.Kv.replace(key, stored.raw, this.serialize(next)),
    );
  }

  public async delete(sessionId: string): Promise<boolean> {
    return this.Kv.del(PREFIX + sessionId);
  }

  public async deleteBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean; except?: string }): Promise<number> {
    return this.endAll((s) => s.SessionId !== opts?.except && belongsTo(s, subject, opts?.includeImpersonations));
  }

  public async listBySubject(subject: IdentityRef, opts?: { includeImpersonations?: boolean }): Promise<ISession[]> {
    return this.matching((s) => belongsTo(s, subject, opts?.includeImpersonations));
  }

  public async deleteByExternalKey(externalKey: string): Promise<number> {
    _check_arg(_is_string())(externalKey, 'externalKey');
    return this.endAll((s) => s.ExternalKey === externalKey);
  }

  public override async deleteByTenant(tenant: string): Promise<number> {
    _check_arg(_is_string())(tenant, 'tenant');
    return this.endAll((s) => s.Tenant === tenant);
  }

  public async truncate(): Promise<void> {
    for (const key of await this.Kv.keys(PREFIX)) {
      await this.Kv.del(key);
    }
  }

  protected async matching(belongs: (session: ISession) => boolean): Promise<ISession[]> {
    const out: ISession[] = [];
    for (const key of await this.Kv.keys(PREFIX)) {
      const raw = await this.Kv.get(key);
      const session = raw === null ? null : this.live(raw);
      if (session && belongs(session)) {
        out.push(session);
      }
    }
    return out;
  }

  protected async endAll(belongs: (session: ISession) => boolean): Promise<number> {
    let count = 0;
    // A session can move to a new id while the keys are read, so one empty pass proves nothing.
    for (let empty = 0; empty < 2; ) {
      const found = await this.matching(belongs);
      empty = found.length === 0 ? empty + 1 : 0;
      for (const session of found) {
        if (await this.delete(session.SessionId)) {
          count++;
        }
      }
    }
    return count;
  }

  protected live(raw: string): ISession | null {
    let row: StoredRow;
    let data: Map<string, unknown>;
    try {
      row = JSON.parse(raw) as StoredRow;
      data = decodeSessionData(row.Data);
    } catch {
      // An error here would fail every request that sends this session, and a revocation that reads all rows. Log it in
      // your store, without the text of the error: it can quote the row.
      return null;
    }
    const session = new UserSession({
      SessionId: row.SessionId,
      Subject: row.Subject,
      Impersonator: row.Impersonator,
      State: row.State,
      Creation: DateTime.fromMillis(row.Creation),
      Expiration: row.Expiration === undefined ? undefined : DateTime.fromMillis(row.Expiration),
      Data: data,
      ExternalKey: row.ExternalKey,
      Tenant: row.Tenant,
    });
    return this.isExpired(session) ? null : session;
  }

  protected serialize(s: ISession): string {
    const row: StoredRow = {
      SessionId: s.SessionId,
      Subject: s.Subject,
      Impersonator: s.Impersonator,
      State: s.State,
      Creation: s.Creation.toMillis(),
      Expiration: s.Expiration?.toMillis(),
      Data: encodeSessionData(s.Data),
      ExternalKey: s.ExternalKey,
      Tenant: s.Tenant,
    };
    return JSON.stringify(row);
  }
}
```

The example scans every key in `listBySubject` and `deleteByExternalKey`. A production store keeps a secondary index per subject, per impersonator and per external key instead, as `RedisSessionStore` does with sets and `DbSessionStore` with indexed columns.

## Important behaviour

- **Revocation depends on `touch`.** A `touch` that writes a deleted row back undoes a logout or ban that raced a request. Use a conditional write.
- **Several requests write one session at the same time.** A store that ignores `only` keeps working, but a request that renews the session then puts back the data it read, over a value another request stored meanwhile. `renewStored(view, only, read, write)` handles it:
  - `read` answers the stored row and its session, `null` when it is gone, cannot be read, or would be refused by `write` for another reason than a change since: such a row would lose every round and end in the error. `write` gets both and the renewed session, writes only when the row did not change since, and says whether it wrote.
  - After a lost write it reads again and puts the entry into the new row. It ends when the entry itself changed (the other write counts as the later one) or the session may no longer be renewed, and throws after ten lost writes.
  - A subclass that overrides `touch` passes `only` on: `super.touch(session, only)`.
- **`delete` decides parallel rotations.** The issuer keeps a rotated copy only when its own `delete` of the old row answered `true`; a store that answers `true` twice lets two rotations of one session succeed.
- **Pending rows.** `applyInitialExpiration()` throws for a pending row without `Expiration`; the issuer always gives one, so the error means the store lost the field.
- **Count.** `deleteBySubject` answers live rows; the count is what `DELETE /user/sessions` of `@spinajs/authn-http` returns as `Revoked`.

## Best practices

- Run both conformance suites against your store:
  - `runSessionIssuerConformance()` of [`@spinajs/authn-testing`](../authn-testing/README.md) drives `DefaultSessionIssuer` over your store (the shipped stores run it).
  - `runSessionProviderConformance(makeProvider)` checks the store contract directly. `makeProvider` gets an expiration config (`service`, `ttl`, `maxLifetime?`) and returns a ready store. It lives in `packages/authn-session/test/conformance/session-provider-conformance.ts` and is not published; the shipped stores import it by relative path inside the monorepo.
- Keep `Data` opaque: never read or rewrite entries starting with `authn:`.
- Keep the expiration logic in the strategy. A store that computes its own deadlines breaks the guarantee that every store expires a session at the same instant.

## Patterns and antipatterns

```ts
// Don't: an unconditional write in touch re-creates a row that a logout just deleted
public async touch(session: ISession): Promise<boolean> {
  this.applyRenewedExpiration(session);
  await this.Kv.set(PREFIX + session.SessionId, this.serialize(session));
  return true;
}

// Do: renew the stored row with renewStored(), and write only when it is still what you read
const written = await this.Kv.replace(key, stored.raw, this.serialize(next));
```

## Examples

### Register the store and its client in the app entry

```ts
import { DI } from '@spinajs/di';
import { KvClient } from './session/kv-session-store.js';
import { PlatformKvClient } from './platform/kv.js';

DI.register(PlatformKvClient).as(KvClient);
```

Loading `kv-session-store.js` runs `@Injectable(SessionProvider)`, which registers `KvSessionStore`. With `authn.session.service: 'KvSessionStore'` the issuer picks it up when it is first resolved.

## Related

- [Session stores](04-session-stores.md): the contract and the shipped stores.
- [Session data codec](06-session-data-codec.md): `Data` serialization.
- [Extending the session store (db)](../session-provider-db/03-extending-the-session-store.md), [Extending the Redis store](../session-provider-redis/03-extending-the-redis-store.md): subclassing a shipped store instead.
