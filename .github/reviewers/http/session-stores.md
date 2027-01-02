---
area: http
paths: []
imports:
  - '@spinajs/session-provider-db'
  - '@spinajs/session-provider-redis'
  - '@spinajs/session-provider-dynamodb'
  - '@spinajs/authn-session'
  - '@spinajs/authn-http'
  - '@spinajs/authn'
  - '@spinajs/authn/contracts'
  - '@spinajs/orm'
  - '@spinajs/di'
symbols:
  - SessionIssuer
  - DefaultSessionIssuer
  - SessionHandle
  - AuthnSession
  - FromSession
  - sessionKey
  - peekingSessions
  - revokeAll
  - revokeTenant
  - sessionCookie
  - clearSessionCookie
  - authnSessionCookie
  - authnClearedSessionCookie
  - ssid
  - SessionProvider
  - SessionExpirationProvider
  - MemorySessionStore
  - DbSessionStore
  - DbSession
  - RedisSessionStore
  - DynamoDbSessionProvider
  - UserSession
  - ISession
  - deleteBySubject
  - listBySubject
  - allowMemoryStore
  - user_sessions
  - session-provider-connection
---

# HTTP reviewer: sessions in an application

Covers what an application, or a package that uses sessions, does with them: which store it takes, how it reads, changes and ends
sessions, the session cookie, and how long a session lives. Own stores, subclasses of a store or of the issuer, queries on the
session table and changes inside `packages/authn-session` and `packages/session-provider-*` are in `session-store-code.md`. Other
cookies are in `responses.md`. Who may call a route is in `guards.md`.

## Read first

- `../_common.md`
- `docs/authn-session/01-issuing-and-restoring-sessions.md`, for every pull request that matches
- ending or listing sessions: `docs/authn-session/02-revocation-and-session-list.md`
- lifetimes: `docs/authn-session/03-expiration-strategies.md`
- a store in configuration or deployment files: `docs/authn-session/04-session-stores.md`, and
  `docs/session-provider-db/01-db-session-store.md`, `docs/session-provider-redis/01-redis-session-store.md` or
  `docs/session-provider-dynamodb/01-dynamodb-session-store.md`
- the cookie: `docs/authn-session/07-session-cookie.md`

In this file, **storage key** is the `SessionId` of a stored session: a hash of the value in the cookie. The **raw id** is the
value in the cookie. A **handle** is either the object `{ id, state }` that `SessionIssuer` works with, whose `id` is the raw id, or
the text that `list()` gives, which can be shown to the user.

## Choosing a store

### HTTP-SESSION-01 (block): the store fits how the application runs

**Why:** With the wrong store users are signed out at each deployment, or a ban misses a session. Both show only in production.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `MemorySessionStore` (default) | tests; a tool with one process that may lose its sessions | more than one instance; restarts while users are signed in |
| `DbSessionStore` | the application already has MySQL, MariaDB, PostgreSQL or SQLite; sessions belong in its backup | SQLite with several machines; nobody runs the migrations |
| `RedisSessionStore` | a Redis server or Sentinel group already runs; many requests and instances; Redis frees expired sessions | Redis Cluster; a server with an `allkeys-*` eviction policy; sessions that must survive a Redis without persistence |
| `DynamoDbSessionProvider` | AWS, several instances, no SQL or Redis wanted | many lists or revocations on a large table: each one scans the whole table; session data near 400 KB |
| own `SessionProvider` | sessions must be in a service that none of these covers | a small difference: make a subclass of a shipped store |

**Find:** Read `authn.session.service` for each environment, the number of instances or replicas in the deployment files, and the
services the application already uses.
**Break:**
- A wrong fit from the table that is visible in configuration or deployment files.
- `authn.session.allowMemoryStore: true` in an application that serves users, to get past the error at the start.
- A change of the store on a running application without a word in the PR that everybody is signed out.
**Lint covers:** no lint rule. Outside development and test the boot refuses `MemorySessionStore`.
**Source:** `docs/authn-session/04-session-stores.md`, "How it works", "`MemorySessionStore`", "Best practices";
`docs/session-provider-redis/01-redis-session-store.md`, "Important behaviour";
`docs/session-provider-dynamodb/03-subject-lookup.md`, "Important behaviour".

### HTTP-SESSION-02 (block): the store is imported, named in configuration and ready to run

**Why:** The import alone selects nothing: the application goes on with the store in memory. A name without the import fails at
the start.
**Find:** Look for the import of the store package or the module of the own class, `authn.session.service`, and what that store
needs: migrations, a server, or a table.
**Break:**
- The package is imported and `authn.session.service` still has another name, or none.
- A subclass or own store is not imported before the issuer is resolved, or configuration has the name of its base class.
- Migrations of `DbSessionStore` run in no step of the deployment: `npx spinajs migrate-up`.
- Neither a connection named `session-provider-connection` nor an entry of `db.Aliases` for it.
- A bundler that changes class names is used, and the store is chosen by its class name.
- Application code resolves the base class while a subclass is configured: that builds a second store with its own connection and
  timer.
**Source:** `docs/authn-session/04-session-stores.md`, "How it works";
`docs/session-provider-db/02-session-table-and-migrations.md`, "Connection";
`docs/session-provider-dynamodb/01-dynamodb-session-store.md`, "Selecting the store".

    import '@spinajs/session-provider-db';                            // bad alone: sessions stay in memory
    authn: { session: { service: 'DbSessionStore' } },                // good: with the import above
    db: { Aliases: { 'session-provider-connection': 'main' } },

## Working with sessions

### HTTP-SESSION-03 (block): application code works with `SessionIssuer`, not with a store

**Why:** A store knows a session by its storage key. An application has a raw id or a handle, and only the issuer turns them into
that key. Given to a store, they find nothing: "sign out the other devices" then ends the current one too. A store class that the
code names itself can also be another one than the configured store.
**Find:** Look for classes of this file's front matter outside a store: an injected store, `DI.resolve(DbSessionStore)`,
`new UserSession(` and queries on `user_sessions`.
**Break:**
- `restore`, `save`, `touch`, `delete` or `deleteBySubject` of a store is called from a controller, service or command. Use
  `SessionIssuer` from `@spinajs/authn/contracts`: `issue`, `restore`, `set`, `rotate`, `revoke`, `revokeAll`, `revokeHandle`,
  `revokeByExternal` or `list`. `peek` and `revokeTenant` are on `DefaultSessionIssuer`.
- A raw id from a cookie, or a handle of `list()`, goes to a store method.
- A session is made with `new UserSession(...)` and saved. It restores as `null`.
- `SessionId` of a listed session goes to a client. Send the `handle` that `list()` of the issuer gives.
**Not a break:** a question that the issuer does not offer, such as a count through `listBySubject()`; `cleanupExpired()` in a
job; `truncate()` in a test; a store, its subclass and their tests.
Without `except`, `deleteBySubject()` on the configured store ends the same sessions as `revokeAll()`, and the page of the Redis
store shows it. It is still a break, because it goes around an issuer that the application replaced: say that, not that a session
stays open.
**Source:** `docs/authn-session/04-session-stores.md`, "Best practices", "Patterns and antipatterns";
`docs/authn-session/02-revocation-and-session-list.md`, "End every session of an identity: `revokeAll(subject, opts?)`";
`docs/session-provider-db/01-db-session-store.md`, "Best practices"; `packages/authn-session/src/issuer.ts`.

    await this.Store.deleteBySubject(subject, { except: session.handle.id });     // bad: ends this session too

    await this.Sessions.revokeAll(subject, { except: session.handle });           // good

### HTTP-SESSION-04 (block): ending sessions ends all that it promises

**Why:** A banned administrator can have open sessions as other users. They belong to those users, so a plain revocation leaves
them open.
**Find:** Look at code that bans, locks or deletes a user, changes a password or a tenant, and follow it to the revocation.
**Break:**
- A ban or a lockout calls `revokeAll()` without `includeImpersonations: true`.
- A ban or a lockout ends the sessions first and blocks the sign-in after that. A login between the two stays.
- A user is deleted with own code and nothing ends the sessions. The stores have no link to the user table.
- "Sign out other devices" ends the current session too, because `except` is missing or holds a storage key or a raw id.
- A failed revocation is caught and the request answers success.
- A closed tenant without `revokeTenant()` of `DefaultSessionIssuer`, or with one call before the tenant refuses new requests.
- Own code ends sessions for a security reason and writes no audit entry. The issuer records nothing.
**Not a break:** `deleteUser()` of `@spinajs/users` in a process that imports `@spinajs/authn-session`: it ends the sessions.
`revokeAll()` directly before or directly after the deletion of the user row: the docs show both.
**Source:** `docs/authn-session/02-revocation-and-session-list.md`,
"End every session of an identity: `revokeAll(subject, opts?)`", "Important behaviour", "Best practices";
`docs/authn-session/01-issuing-and-restoring-sessions.md`, "Important behaviour";
`docs/authn-session/recipes/03-sign-out-other-devices-or-everywhere.md`, "Pitfalls";
`docs/session-provider-db/01-db-session-store.md`, "Important behaviour".

### HTTP-SESSION-05 (block): a session id and session data never reach a log, an error or a metric

**Why:** The storage key is the key of a credential, and the data holds the state of a login. People who read logs must not get
either.
**Find:** Look at log lines, error texts, span attributes and metric labels in code that handles a session, also in tests of a
store that print rows.
**Break:**
- `SessionId`, a raw id, the cookie value or `Data` in a log line or an error, also inside a whole session object.
- An error of a storage client is logged as it came. Errors of `ioredis` carry keys and values.
**Not a break:** the subject, a count, a table name, or the `sessionHandle` of the login facts.
**Source:** `packages/session-provider-db/CLAUDE.md`, "Invariants"; `packages/session-provider-redis/CLAUDE.md`, "Invariants";
`docs/session-provider-redis/03-extending-the-redis-store.md`, "Important behaviour".

### HTTP-SESSION-06 (fix): session data is small, plain and written through the issuer

**Why:** The data is read on each request, in some stores as one text with a size limit. Keys of the framework share the map.
**Find:** Look for `set(` of `SessionIssuer`, for `@FromSession()` and `session.get()`, and for reads of `Data` or `data`.
**Break:**
- A list of rights, a profile, a file or a search result is kept in the session. Keep an id, and load the rest.
- A value that the codec does not keep: a class instance comes back as a plain object. `Map`, `Set`, `Date` and `DateTime` are
  kept.
- A value that must follow the user to other devices. It belongs on the user.
- Code changes an entry of `Data` that starts with `authn:`, outside the issuer.
- The code reads a value back from the same `Session` object after `set()`. The object is a copy from the start of the request.
- A value is read with a cast. An entry can come from an older release of the application: read it with
  `sessionKey(name, decode)`.
- `set()` or `restore()` runs inside an own transaction on the session connection. The row stays locked, and on MySQL the repeat
  after a conflict reads the old row each time.
- Nothing handles `SessionWriteConflict` where the same key is written by parallel requests.
**Not a break:** two parallel writes of one key where the last value is good enough.
**Source:** `docs/authn-session/06-session-data-codec.md`, "Important behaviour";
`docs/authn-session/recipes/04-keep-your-own-data-on-the-session.md`, "Pitfalls";
`docs/session-provider-db/01-db-session-store.md`, "Important behaviour".

### HTTP-SESSION-25 (block): a check in the background does not count as activity of the user

**Why:** `restore()` moves the idle limit. A check that runs every minute keeps an abandoned session open until its hard end.
**Find:** Look for `restore(` of the issuer outside the handling of a request: a timer, a job, a check of open sockets, a poll.
**Break:**
- Such code calls `restore()`. Use `peek()` of `DefaultSessionIssuer`, or `peekingSessions(fn)` around code that you do not
  control.
- `peekingSessions()` is used with an issuer that does not extend `DefaultSessionIssuer`: that one ignores it.
**Not a break:** `restore()` for a request or a message that the user sent.
**Source:** `docs/authn-session/01-issuing-and-restoring-sessions.md`, "Best practices", "Patterns and antipatterns";
`docs/authn-session/09-extending-the-session-issuer.md`, "Important behaviour".

### HTTP-SESSION-26 (block): a session that gets more rights gets a new id first

**Why:** A copy of the cookie that somebody took before the change otherwise has the new rights too.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `rotate()`, then `set()`, then the new cookie | a right that the application itself keeps in the session, such as an open cash drawer | a second factor |
| `AuthnService.stepUp()`, `POST /auth/mfa/step-up` | a live session that proves a second factor | a right without a factor |
| `AuthnService.completeMfa()` | a pending session that finishes its sign-in | a session that is active already |
| `issue()` for the other identity, then `revoke()` of the old session | the session belongs to somebody else from now on | a change of data |

**Find:** Look for `set(` of a value that a policy or a guard reads later, and for `rotate(`, `elevate(` and `reissue(`.
**Break:**
- A right is stored with `set()` and the id stays the same.
- `set()` runs before `rotate()`, or on the old handle. When `rotate()` fails, the old id has the right.
- The reply does not send the cookie for the handle that `rotate()` gave. The user is signed out.
- `elevate()` or `reissue()` is called outside `@spinajs/authn`, without a factor that was checked just before.
**Not a break:** `set()` of a choice that gives no right, such as a warehouse or a language.
**Source:** `docs/authn-session/01-issuing-and-restoring-sessions.md`, "Best practices", "Rotate, elevate, reissue and write data",
"Patterns and antipatterns"; `docs/authn-session/recipes/04-keep-your-own-data-on-the-session.md`, "Variations", "Pitfalls".

    await this.Sessions.set(handle, DrawerOpen.name, true);                       // bad: the old cookie gets the right
    return new Ok({ open: true });

    const next = await this.Sessions.rotate(handle);                              // good
    await this.Sessions.set(next, DrawerOpen.name, true);
    return new Ok({ open: true }, { Coockies: [authnSessionCookie(this._cfg, next)] });

### HTTP-SESSION-28 (block): a session that waits for its second factor is not a signed-in user

**Why:** `@AuthnSession()` and `@FromSession()` also give a pending session. Somebody with only the password then uses the route.
**Find:** For each route with one of these two arguments, and each own use of `restore()`, look for the guard or the test of the
state.
**Break:**
- The route has no `@Policy(Authenticated)` of `@spinajs/authn-http` and no other guard that needs a principal.
- Own code takes any result of `restore()` as signed in, without a look at its `state`.
**Not a break:** the routes that finish the second factor, and the sign-out.
**Source:** `docs/authn-session/recipes/04-keep-your-own-data-on-the-session.md`, "Pitfalls";
`docs/authn-session/01-issuing-and-restoring-sessions.md`, "Important behaviour".

## The session cookie

### HTTP-SESSION-27 (block): the session cookie is made by the functions of the framework

**Why:** The name, the flags and the prefix depend on configuration and environment. A cookie made by hand misses one of them, or
is not found again by the middleware that reads it.
**Choices:** `authnSessionCookie(config, handle)` and `authnClearedSessionCookie(config)` of `@spinajs/authn-http` in a route. In
another transport `sessionCookie(rawId, cookieConfig, undefined, appEnvOf(config))` and `clearSessionCookie(cookieConfig, env)` of
`@spinajs/authn-session`.
**Find:** Look for `ssid`, `authn.session.cookie` and `Coockies` in code that signs in, signs out or rotates.
**Break:**
- A cookie with the session id is written by hand, or its name is a literal. To read the name use `sessionCookieName()`.
- `sessionCookie()` or `clearSessionCookie()` gets no environment in an application that also runs in development: without one they
  act as in production, and plain `http` does not get the cookie.
- The cookie is cleared and the session is not revoked. A copy of the cookie still works.
**Not a break:** the session is revoked and the cookie stays: the next request with it is anonymous.
**Source:** `docs/authn-session/07-session-cookie.md`, "Flags and the app env", "Important behaviour", "Patterns and
antipatterns"; `docs/authn-session/recipes/03-sign-out-other-devices-or-everywhere.md`, "Pitfalls".

## Lifetime

### HTTP-SESSION-07 (block): the expiration strategy limits how long a stolen session works

**Why:** With `SlidingExpiration` alone, each request moves the end further. A stolen cookie that is used once in half an hour
works for ever.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `SlidingCappedExpiration` (default) | most applications: an idle limit and a hard end | |
| `AbsoluteExpiration` | kiosks, banking steps, a fixed shift: activity must not extend the session | users who work for hours without signing in again |
| `SlidingExpiration` | an internal tool with another hard limit, such as a proxy or a short device session | an application on the internet |
| own `SessionExpirationProvider` | the lifetime depends on the session: role, device, office hours | other numbers: set `ttl` and `maxLifetime` |

**Find:** Read `authn.session.expiration.*` and `pendingTtlSeconds`. For an own strategy read `initial()` and `renew()`.
**Break:**
- `ttl` or `maxLifetime` is written as seconds or milliseconds. Both are minutes; `pendingTtlSeconds` is in seconds.
- A session that never expires for people: a strategy that returns `undefined`.
- An own `renew()` changes the session it gets, writes or calls a service. It runs several times for one request and must only
  compute.
- `null`, a `Date` or a number as the result: the session is stored as expired.
- An own `initial()` counts from now and ignores an old `Creation`: a new id after a step-up then starts a new lifetime.
- The cookie, a middleware or a store computes its own end of the session.
- An own value of the strategy is kept under `authn.session.expiration`. The schema describes only `service`, `ttl` and
  `maxLifetime` there: read it with `@Config` from a path of the application.
**Source:** `docs/authn-session/03-expiration-strategies.md`, "Shipped strategies",
"`SessionExpirationProvider`: custom implementation", "Important behaviour", "Best practices".

## SQL

### HTTP-SESSION-14 (fix): expired rows of `DbSessionStore` are swept

**Why:** Unlike Redis and DynamoDB, a SQL database deletes nothing by itself. The table grows with every login.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| the timer, `authn.session.db.cleanupInterval` (10 minutes by default) | a server that runs all the time; several instances are harmless | functions or processes that live only for one request |
| `cleanupInterval: 0` and `cleanupExpired()` in a scheduled job | one place that sweeps, at a quiet hour | an application without a scheduler |

**Find:** Read `authn.session.db.cleanupInterval` and look for a job that calls `cleanupExpired()`.
**Break:**
- `cleanupInterval: 0` and no job.
- The job resolves `DbSessionStore` while a subclass is configured. Inject the configured class.
- An own sweep that selects old rows and then deletes them by key. It removes a session that was renewed in between.
**Not a break:** an override of `cleanupExpired()` whose `DELETE` itself holds the expiry condition.
**Source:** `docs/session-provider-db/03-extending-the-session-store.md`;
`docs/session-provider-db/recipes/02-sweep-expired-sessions-from-a-scheduled-job.md`, "Steps", "Pitfalls";
`docs/session-provider-db/01-db-session-store.md`, "Expired-session sweep, `cleanupExpired()`".

## Redis

### HTTP-SESSION-15 (block): the Redis server keeps every session and every index

**Why:** Redis with an `allkeys-*` policy removes the list of the sessions of a user when memory is short. A ban then reads an
empty list and ends nothing.
**Find:** Read `authn.session.redis`, and the configuration of the server in deployment files. Look for what else uses the same
server.
**Break:**
- `maxmemory-policy` is `allkeys-*`. Use `noeviction` and a server for the sessions, or the setup that the page names for one
  server.
- A Redis Cluster. Use one server or Sentinel, with both `sentinels` and `name`.
- No `keyPrefix` on a server or database that another application also uses: `truncate()` then deletes its `session:*` keys too.
- `FLUSHDB` or `FLUSHALL`, also in a test. Use `truncate()`.
- A changed `keyPrefix` or `db` on a running application without a word that everybody is signed out.
- No `commandTimeout` in an application that must answer when Redis hangs: each request then waits without a limit.
**Source:** `docs/session-provider-redis/01-redis-session-store.md`, "Important behaviour", "Best practices",
"Patterns and antipatterns".

## DynamoDB

### HTTP-SESSION-17 (block): the table and the role of the store are the documented ones

**Why:** A missing action of the role shows only when the first user is banned. A table without the time to live grows for ever.
**Find:** Read `authn.session.aws`, and the table and role in infrastructure code.
**Break:**
- Infrastructure code makes the table, and `createTable` is not `false`. The role then also needs the right to create tables.
- `createTable: false`, and no step of the deployment makes the table. The application starts, and the first sign-in fails.
- Two environments share one table: `truncate()` of one empties both.
- The table has another key than `SessionId` (`HASH`, type `S`), has a sort key, or has no time to live on `Expiration`.
- The role misses one of `dynamodb:GetItem`, `PutItem`, `UpdateItem`, `DeleteItem` and `Scan`, or has `dynamodb:*` or
  `Resource: '*'`.
- `credentials` in configuration on AWS. Leave them out, so that the role of the instance or task signs.
- A test without an `endpoint` of a local table or `FakeDynamo`: it reaches a real account.
**Source:** `docs/session-provider-dynamodb/01-dynamodb-session-store.md`, "Best practices", "Schema";
`docs/session-provider-dynamodb/recipes/02-provision-the-table-with-least-privilege-iam.md`, "Steps", "Pitfalls";
`docs/session-provider-dynamodb/02-client-and-table-provisioning.md`, "Important behaviour".

## Features without a rule

- `authn.session.touchThresholdSeconds` (60 by default): how often a used session is written. `0` writes on each request, which is
  slower and not wrong.
- The boot checks of `http.cookie.secret` and of `MemorySessionStore`: the start fails with a clear message.
- Ranges of `authn.session.*`: the configuration schema refuses a wrong type or value at the start.
- Sign-in, second factor, impersonation and the role switch: `@spinajs/authn` and `@spinajs/authn-http` do them and call the
  issuer.
- Sessions of open sockets: `socket-access.md`.
