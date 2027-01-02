---
area: http
paths:
  - 'packages/session-provider-*/src/**'
  - 'packages/authn-session/src/**'
imports:
  - '@spinajs/session-provider-db'
  - '@spinajs/session-provider-redis'
  - '@spinajs/session-provider-dynamodb'
  - '@spinajs/authn-session'
  - '@spinajs/authn/contracts'
  - '@spinajs/orm'
symbols:
  - SessionProvider
  - DefaultSessionIssuer
  - MemorySessionStore
  - DbSessionStore
  - DbSession
  - RedisSessionStore
  - RedisSessionConnection
  - DynamoDbSessionProvider
  - StoredSessionReader
  - SessionInit
  - Session
  - encodeSessionData
  - decodeSessionData
  - user_sessions
  - session-provider-connection
---

# HTTP reviewer: code of a session store and of the issuer

Covers code that keeps sessions: the contract of every `SessionProvider`, own stores and subclasses, an own session class or issuer,
queries on the session table, and changes inside `packages/authn-session` and `packages/session-provider-*`. What an application
does with sessions, which store fits and how long a session lives are in `session-stores.md`.

## Read first

- `../_common.md`
- `docs/authn-session/05-writing-a-session-store.md`, for every own store, subclass or change of a store
- the page about extending the store: `docs/session-provider-db/03-extending-the-session-store.md`,
  `docs/session-provider-redis/03-extending-the-redis-store.md` or
  `docs/session-provider-dynamodb/01-dynamodb-session-store.md`
- an own session class: `docs/authn-session/08-custom-session-class.md`; an own issuer:
  `docs/authn-session/09-extending-the-session-issuer.md`
- `CLAUDE.md` of the package, when the pull request changes `packages/session-provider-*` or `packages/authn-session`

In this file, **storage key** is the `SessionId` of a stored session: a hash of the value in the cookie. The **raw id** is the
value in the cookie. A **handle** is either the object `{ id, state }` that `SessionIssuer` works with, whose `id` is the raw id, or
the text that `list()` gives, which can be shown to the user.

## Own stores and subclasses

### HTTP-SESSION-08 (block): `touch` renews only the row that is still there

**Why:** A request reads the session, a logout deletes it, and the request writes it back. The user is signed in again after the
logout, or a banned user after the ban.
**Find:** In each class that extends `SessionProvider`, read `touch()` and the write that it ends in.
**Break:**
- The write is a plain set, an upsert or `save()`. It needs a condition of the storage: written only when the row still holds what
  was read.
- The store reads and writes in two steps without `renewStored(view, only, read, write)` of the base class.
- `only` is ignored, so the data of the caller replaces what another request stored meanwhile.
- Anything but `Data` comes from the caller: `State`, `Subject`, `Creation` or `Expiration`.
- A pending session gets a later end, or becomes active.
- `write` refuses a row for a reason that `read` does not check: ten rounds are lost, and the request ends with
  `SessionWriteConflict`.
**Source:** `docs/authn-session/05-writing-a-session-store.md`, "How it works", "Important behaviour",
"Patterns and antipatterns".

    await this.Kv.set(key, this.serialize(session));                            // bad: brings back a deleted row
    return this.renewStored(session, only, read,                                // good
      (stored, next) => this.Kv.replace(key, stored.raw, this.serialize(next)));

### HTTP-SESSION-09 (block): `delete` and the revocations are exact under parallel requests

**Why:** A rotation moves a session to a new id while a ban reads the rows. A ban that reads once misses it. When two deletes of
one row both answer `true`, two copies of the session live on.
**Find:** Read `delete`, `deleteBySubject`, `deleteByExternalKey`, `deleteByTenant` and what they call.
**Break:**
- `delete` reads first and deletes then, or answers `true` without knowing that this call removed the row.
- A store that reads page by page or key by key stops after the first empty pass. It needs two in a row.
- Matching is written by hand. Use `belongsTo(session, subject, opts?.includeImpersonations)`, `refMatches` and `principalKey`.
- Expired or damaged rows of the owner are left out of a revocation. They are deleted, and not counted.
- `except` is compared with something other than the storage key.
- `deleteByTenant` accepts `null` or another value that is not text: a query builder then selects the rows of no tenant.
- `deleteByTenant` or `ExternalKey` is not supported although the application uses tenants or an identity provider. The base class
  answers `NotSupported`.
- An index next to the rows that is written in a second step, or that expires before its sessions.
**Source:** `docs/authn-session/05-writing-a-session-store.md`, "How it works", "`SessionProvider`: custom implementation",
"Important behaviour".

### HTTP-SESSION-10 (block): stored rows are read with `StoredSessionReader`, and a damaged row signs nobody in

**Why:** An unreadable end that is taken as "no end" gives a session for ever. An error for one bad row fails every request of
that user.
**Find:** Read the code from the stored row to the `ISession`, and `restore()`.
**Break:**
- Own parsing of `Subject`, `State`, `Creation`, `Expiration` or `Data` instead of `Reader.read(...)`.
- A stored value that cannot be converted is given to the reader as `undefined`. Give it as it is: for `Expiration`, `undefined`
  means "never".
- SQL `NULL` in `Expiration` is given as `null`: the session then counts as damaged. Map only this one to `undefined`.
- An unreadable `Impersonator`, `ExternalKey` or `Tenant` is dropped. A revocation cannot find that session, so it must not live.
- `restore()` throws for a damaged row, or returns an expired one. Call `isExpired()` on each read.
- `Data` is written with `JSON.stringify`. Use `encodeSessionData` and `decodeSessionData`.
- `save()` computes the end by itself, or writes before `applyInitialExpiration()`.
**Source:** `docs/authn-session/05-writing-a-session-store.md`, "Damaged rows", "How it works";
`docs/authn-session/06-session-data-codec.md`, "Best practices".

### HTTP-SESSION-11 (block): a subclass of a store keeps what the base guarantees

**Why:** A subclass is chosen for one small change, and an override without `super` loses the guarantees of the whole store.
**Find:** For each class that extends a shipped store, compare each override with the method of the base.
**Break:**
- No `@Injectable(SessionProvider)`, or `authn.session.service` still has the name of the base.
- `super.touch(session)` without `only`. Write `super.touch(session, only)`.
- `super.deleteBySubject(subject)` without `opts`: a ban then misses impersonations, and `except` is lost.
- `resolve()` without `super.resolve()`.
- `restore()` or `listBySubject()` answers from an own cache. A logout is then not seen.
- A call to another service is awaited in `restore()`: it runs on each request of a signed-in user.
- An overridden `delete()` throws because of its added work. In the DynamoDB store a revocation stops there, and the sessions that
  it did not reach stay open.
**Source:** `docs/session-provider-db/03-extending-the-session-store.md`, "Session store: wrap a public method",
"Patterns and antipatterns"; `docs/session-provider-redis/03-extending-the-redis-store.md`,
"Session store: subclass `RedisSessionStore`"; `docs/session-provider-dynamodb/01-dynamodb-session-store.md`,
"`DynamoDbSessionProvider`: custom implementation"; `docs/session-provider-dynamodb/03-subject-lookup.md`, "Important behaviour".

    public override touch(session: ISession) { return super.touch(session); }                       // bad
    public override touch(session: ISession, only?: string) { return super.touch(session, only); }  // good

### HTTP-SESSION-12 (block): an own store runs both conformance suites

**Why:** The rules above concern two requests at the same moment. Tests written for one request pass with every one of these
faults.
**Find:** Look for the test file of the store, and for the option `interleave`.
**Break:**
- No `runSessionProviderConformance()` of `@spinajs/authn-session/testing`, or no `runSessionIssuerConformance()` of
  `@spinajs/authn-testing`.
- A store that reads and writes in two steps runs the first suite without `interleave`. The cases for parallel writes are then not
  run, and nothing says so.
- A subclass that overrides `touch`, `delete`, a revocation or the lookup, and runs neither suite.
**Source:** `docs/authn-session/05-writing-a-session-store.md`, "Best practices", "Test the store".

## Own session class and issuer

### HTTP-SESSION-29 (block): an own session class or issuer keeps the parent's work

**Why:** authn reads the active role and the impersonation through the session object, and the order of writes in the issuer is what
makes a logout final.
**Choices:** a change of where sessions are needs an own store, of when they end an own strategy, of how data is read an own
`Session` class. Extend `DefaultSessionIssuer` only for the rest, such as what the device list shows.
**Find:** Look for `extends Session`, `extends DefaultSessionIssuer`, `.as(Session)` and `@Injectable(SessionIssuer)`.
**Break:**
- The session class has no `@NewInstance()`, uses `@Inject` in the constructor, or depends on an `AsyncService`: the restore throws.
- It overrides `activeRole`, `impersonation`, `impersonator`, `pendingSteps`, `get` or `has`, or filters the data it gets.
- It is registered in a child container, or after the first request. The middleware uses the issuer of the root container.
- `rotate`, `set`, `elevate`, `reissue` or `moveTo` is written again instead of calling `super`. A copy that is saved after a logout
  brings the session back.
- An override of `set` lets `Subject`, `State`, `Impersonator` or a key with `authn:` through.
- An override of `refresh` stores an own entry without its name: `Store.touch(session, key)`.
- An issuer written from nothing without `runSessionIssuerConformance()` of `@spinajs/authn-testing`.
**Source:** `docs/authn-session/08-custom-session-class.md`, "`Session`: custom implementation";
`docs/authn-session/09-extending-the-session-issuer.md`, "Services and extension points", "Best practices", "Patterns and
antipatterns".

## SQL

### HTTP-SESSION-13 (block): own code on `user_sessions` keeps the rules of `DbSessionStore`

**Why:** A replica still shows a session that was just ended. A `NULL` written into `Expiration` makes a session without an end.
**Find:** Look for queries on `DbSession`, raw SQL on `user_sessions`, overrides of `toSession()` or `matching()`, and migrations
on `session-provider-connection`.
**Break:**
- A query that decides about access reads without `.onPrimary()`.
- A hand-written date comparison decides whether a session is live. Use the scopes `live(now)`, `passed(now)` and
  `pendingForever()`.
- `Expiration = NULL` as a repair of bad rows. Delete them.
- `Data` is read as text, or as an object, in all engines. MySQL and PostgreSQL give an object, SQLite a text.
- A migration of the application that changes this table names another connection, or runs before the migrations of the package.
- An own column is `NOT NULL` without a default: `save()` does not know it, and every login fails.
- A foreign key to the user table: subjects are not only users.
**Not a break:** a report that counts rows from a replica.
**Lint covers:** `no-dialect-check`, `rows-affected`, and the rules about migrations and floating queries.
**Source:** `docs/session-provider-db/02-session-table-and-migrations.md`, "Query scopes", "Important behaviour",
"Best practices"; `docs/session-provider-db/03-extending-the-session-store.md`, "Extra migrations", "Important behaviour".

## Redis

### HTTP-SESSION-16 (block): the Redis connection and own commands go through the hooks of the package

**Why:** `RedisSessionConnection` closes the connection, reports an outage once and removes keys and passwords from errors. An own
client does none of this.
**Find:** Look for `new Redis(`, `createClient`, `RedisSessionConnection` and for own methods in a subclass of
`RedisSessionStore`.
**Break:**
- `createClient()` is overridden on the store. It is never called. Make a subclass of `RedisSessionConnection` and override
  `clientOptions()` or `createClient(url, options)`.
- An own method of the store calls Redis outside `this.run(...)`.
- An own key that is not made with `sessionKey()` or `indexKey()`, or an own index that `truncate()` and the revocations do not
  know.
- `createClient()` hands out a client that other code uses too, and `dispose()` is not overridden: it closes that client for all.
- A test with `ioredis-mock` does not call `truncate()` first: all mock clients share their keys.
**Source:** `docs/session-provider-redis/03-extending-the-redis-store.md`, "Redis connection: `RedisSessionConnection`",
"Key layout: `sessionKey()` and `indexKey()`", "Important behaviour";
`docs/session-provider-redis/recipes/02-test-without-a-redis-server.md`, "Steps", "Pitfalls".

## DynamoDB

### HTTP-SESSION-18 (block): a faster lookup of a subject's sessions accepts a late index knowingly

**Why:** A list or a revocation scans the table, which costs time and money on a large one. An index is faster, but shows a new
session a moment later: a ban can miss it.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| the scan of the package | small and middle tables; few bans and lists | a list on each page view; a table with a very large number of sessions |
| subclass with `matching()` and `deleteMatching()` over an index | many lists and revocations on a large table | an application that must be sure at the first call that no session is left |

**Find:** Look for overrides of `matching()`, `deleteMatching()` and `scan()`, and for calls of `list()` on frequent routes.
**Break:**
- `list()` of the issuer, or a count, runs on each request or page view with the scan.
- A revocation reads from an index, and neither the PR nor the code says that a session saved a moment before can be missed.
- An override filters out expired items: damaged items then stay after a ban.
- An override reads only the first page, without `LastEvaluatedKey`.
- An index on the subject alone, used for impersonations too.
**Source:** `docs/session-provider-dynamodb/03-subject-lookup.md`, "`matching`: custom implementation", "Important behaviour",
"Best practices".

## Changes inside the packages

Read the "Invariants" of the `CLAUDE.md` of the changed package next to these rules.

### HTTP-SESSION-20 (block): a change of the contract reaches every store

**Why:** The issuer is written once and trusts all stores. A rule that one store does not keep is a hole in applications that use
it.
**Find:** For a changed or new member of `SessionProvider` or `ISession`, or a changed rule, open the memory, SQL, Redis and
DynamoDB store and the conformance suite.
**Break:**
- One of the four stores is not changed, and the PR does not say why it already keeps the rule.
- The rule is tested in one store only. Its case belongs in `packages/authn-session/src/testing/`.
- A new abstract method, or a new required field of `ISession`: stores of applications no longer compile. Give a default in the
  base class that refuses, as `deleteByTenant` does.
- The new field misses the save, the read, the copy or the renewal in one store.
- The table of rules in `docs/authn-session/05-writing-a-session-store.md` and the fields in
  `docs/authn-session/04-session-stores.md` stay old.
**Source:** `packages/authn-session/CLAUDE.md`, "Where a change reaches further"; `packages/session-provider-redis/CLAUDE.md`,
"Where a change reaches further".

### HTTP-SESSION-21 (block): sessions that are stored today stay readable

**Why:** A release with another format signs every user out, or reads an old row wrongly and lets it live.
**Find:** Look for changes of column names, attributes, JSON fields, key names, the codec and `principalKey`. Read an old row with
the new code, and a new row with the old code while a deployment is half done.
**Break:**
- A field, key name or attribute is renamed or gets another unit without a read of the old form.
- An old row without the new field counts as damaged.
- The codec writes a form that it cannot read from before, or that the former release reads as another value.
- A released migration of `session-provider-db` is changed. Add a new one.
**Lint covers:** a repository test checks that the `up()` of a released migration does not change.
**Source:** `packages/session-provider-redis/CLAUDE.md`, "Where a change reaches further";
`packages/session-provider-dynamodb/CLAUDE.md`, "Where a change reaches further"; `packages/authn-session/CLAUDE.md`,
"Invariants".

### HTTP-SESSION-30 (block): a change of the issuer keeps the order that makes a logout final

**Why:** A logout can happen between any two steps of the issuer. With another order the session comes back under a new id, and
nobody can see it.
**Find:** For a change of `packages/authn-session/src/issuer.ts`, write down the calls to the store in `moveTo`, `refresh` and
`set`. Put a `delete` of the row between each two and say what is left.
**Break:**
- `moveTo` does not do: save the copy, test its expiry, read the old row, delete it, keep the copy only when this delete answered
  `true`.
- An existing row is written with `save()`. Only `touch()` refuses to bring back a deleted one.
- `set` or `refresh` calls `touch(session)` without the name of the entry.
- `refresh` leaves `authn:lastSeenAt` as it is on a write: parallel requests then lose all rounds.
- Something other than `refresh` catches `SessionWriteConflict`. `set` must pass it on.
- A way other than `elevate` makes a pending session active, or something extends it.
- The result of `storageKeyOf`, `sessionHandleOf` or `externalKeyOf` changes: everybody is signed out, or a logout that the
  identity provider starts finds nothing.
- `'*'` is stored in `ISession.Tenant`.
- A new rule has no case in `runSessionIssuerConformance()` of `packages/authn-testing`.
**Source:** `packages/authn-session/CLAUDE.md`, "Invariants", "Where a change reaches further".

### HTTP-SESSION-31 (block): the cookie functions cannot be made weaker by configuration

**Why:** `authn-http` and its CSRF guard trust the name and the flags that these functions give.
**Find:** For a change of `packages/authn-session/src/cookie.ts`, write down the result for no environment, `production` and
`development`, each with and without `hostPrefix`.
**Break:**
- A configured key is copied after the security flags: `httpOnly: false` then works.
- A missing environment counts as development, or the code reads `NODE_ENV` itself.
- A result changes, and the callers in `authn-http` are not looked at: the middleware, the CSRF guard, the socket session source
  and `v3/responses.ts`.
- A module that reads `authn.session` does not import `./register-schema.js`. Loaded alone, it has no defaults.
**Source:** `packages/authn-session/CLAUDE.md`, "Invariants", "Where a change reaches further";
`docs/authn-session/07-session-cookie.md`, "How it works", "Important behaviour".

### HTTP-SESSION-22 (block): SQL of `session-provider-db` decides the same as `isExpired()`

**Why:** The sweep and the revocations judge in SQL, the rest in Node. When they differ, the sweep deletes a live session or a
dead one comes back.
**Find:** Read each changed query together with `persistable()`, `rows()`, `toSession()` and the scopes of `DbSession`.
**Break:**
- `Expiration` is written without `persistable()`: an invalid date becomes `NULL`, which means "never".
- A select whose rows go to `toSession()` does not start with `this.rows()`.
- The `UPDATE` of `touch()` misses `State`, expiry, impersonator or the comparison of `Data`, or compares `Data` with text that
  was encoded here instead of read from the server.
- A revocation ends with a `DELETE` that has `live()` in its condition.
- One of `live()`, `passed()`, `pendingForever()` and `isExpired()` changes alone.
- The `DELETE` of the sweep does not repeat the expiry condition, or its two conditions become one `OR`.
- SQL is checked on SQLite only, for a change that touches JSON, dates or comparison of text.
**Source:** `packages/session-provider-db/CLAUDE.md`, "Invariants".

### HTTP-SESSION-23 (block): `session-provider-redis` changes a row and its indexes together

**Why:** A session that is missing in an index set lives on after its ban. Two separate commands are enough for that.
**Find:** Read each changed command, script and key, and `indexSetsOf()`, `keyPatterns()` and `run()`.
**Break:**
- A row and its index sets change outside one `MULTI`.
- A new index is missing in `indexSetsOf()`, in `keyPatterns()` or in `StoredSessionReader` of `authn-session`.
- An index set gets a time to live.
- `touch` writes with a plain `SET`, or not through `TOUCH_SCRIPT` with the text that was read.
- A read removes a live session of the owner from a set.
- A script builds a key inside its text. Keys go through `KEYS`, or the prefix is missing.
- A public method calls Redis outside `run()`, or has no row in `CELLS` of `test/ioredis-errors.test.ts`.
**Source:** `packages/session-provider-redis/CLAUDE.md`, "Invariants".

### HTTP-SESSION-24 (block): `session-provider-dynamodb` reads consistently and writes with a condition

**Why:** DynamoDB answers old data by default and removes expired items up to days late. Without the two measures a logout is not
seen.
**Find:** Read each changed command: its consistency, condition, return values and pages.
**Break:**
- A `GetItem` or `Scan` without `ConsistentRead: true`, or a lookup over a secondary index inside the package.
- Code takes an item that exists as a session that lives. `isExpired` decides.
- `touch` uses `PutItem`, or an `UpdateItem` without the conditions on `State`, expiry and `Data`.
- `delete` does not answer from `ReturnValues: 'ALL_OLD'`.
- `deleteAll()` ends after one scan without a find.
- `toSession()` gives `undefined` for an attribute of the wrong type.
- `Expiration` in milliseconds, or earlier than now. Use `expirationTtl`.
- A new AWS command without its action in the recipe about the role and in "Best practices" of the page of the store.
- The signature of a protected method changes: applications override them.
**Source:** `packages/session-provider-dynamodb/CLAUDE.md`, "Invariants", "Where a change reaches further".

## Features without a rule

- Creating the DynamoDB table, `FakeDynamo` and the general Redis connection: in `packages/dynamodb` and `packages/redis`.
- Which store fits, its configuration, the sweep of expired rows and the limits of the lifetime: `session-stores.md`.
