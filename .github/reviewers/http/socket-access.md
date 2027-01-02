---
area: http
paths:
  - 'packages/http-socket/src/access.ts'
  - 'packages/http-socket/src/access-contributor.ts'
  - 'packages/http-socket/src/access-push.ts'
  - 'packages/http-socket/src/authn-source.ts'
  - 'packages/http-socket/src/connection-context.ts'
  - 'packages/http-socket/src/origin.ts'
  - 'packages/http-socket/src/policies.ts'
  - 'packages/http-socket/src/principal-guard.ts'
  - 'packages/http-socket/src/server.ts'
  - 'packages/http-socket/src/interfaces.ts'
  - 'packages/http-socket/src/dispatcher.ts'
  - 'packages/http-socket/src/stages/access-fields.ts'
  - 'packages/http-socket/src/stages/authentication.ts'
  - 'packages/http-socket/src/stages/policies.ts'
  - 'packages/authn-http/src/socket/**'
  - 'packages/tenancy-http/src/socket.ts'
  - 'packages/tenancy-http/src/socket-sweep.ts'
  - 'packages/http-socket-example/src/**'
imports:
  - '@spinajs/http-socket'
  - '@spinajs/authn-http/socket'
  - '@spinajs/tenancy-http/socket'
symbols:
  - BaseSocketController
  - SocketPrincipalSource
  - AuthnCredentialSource
  - SocketPrincipalGuard
  - SocketConnectionContext
  - SocketPolicy
  - SocketPolicyGroup
  - ISocketPolicyRequest
  - SocketPolicyGate
  - SocketAccess
  - SocketAccessPolicy
  - SocketResourceExtractor
  - fromPayload
  - SocketAccessPushTransport
  - SocketServer
---

# HTTP reviewer: who may use a socket

Covers principals and the handshake, checking them again, the context of a connection, policies, `@SocketAccess` and the push of
changed rights. Who may join a room and what a push holds is in `socket-replies.md`; controllers and middlewares in
`socket-handlers.md`; durable commands, limits, shutdown and several instances in `socket-durable.md`; the client in
`socket-client.md`.

`@SocketPolicy` takes the `BasePolicy` classes of `@spinajs/http`, and `handshake.address` comes from its `RealIp`. So a change of
a policy or of `RealIp` there can also change sockets.

## Read first

- `../_common.md`
- `packages/authn-http/CLAUDE.md`, when the pull request changes that package
- Handshake and principals: `docs/http-socket/08-principal-sources.md`, `docs/http-socket/09-revalidation.md`,
  `docs/http-socket/recipes/02-authenticate-connections-and-close-revoked-ones.md`
- Sign-in with the session cookie: `docs/authn-http/18-socket-sessions.md`
- Values of a connection: `docs/http-socket/18-connection-context.md`; the tenant: `docs/tenancy-http/03-sockets.md`
- Policies and rights: `docs/http-socket/10-policies-and-access.md`, `docs/http-socket/11-access-change-push.md`,
  `docs/http-socket/recipes/03-authorize-commands-with-permissions.md`

## Principals

### HTTP-SOCKETAUTH-01 (block): a credential is read by the source that is made for it

**Why:** An own source repeats checks that the framework has: signatures, throttling, revoked keys, the state of the user. The one
that is forgotten lets a disabled user in.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `AuthnCredentialSource`, built in | Tokens, keys and signatures of `@spinajs/authn`, sent as `auth.token` or a header | Cookies: it never reads them |
| `import '@spinajs/authn-http/socket'` | The session cookie of the same site | Clients that are no browser |
| `CredentialExtractor` of `@spinajs/authn` | A new place or form of a credential that authn can check, on http too | A credential that authn does not know |
| A subclass of `AuthnCredentialSource` with its own `extract()` | The same, for sockets only | |
| An own `SocketPrincipalSource` | A credential that is not in authn, such as a device token | Users, API keys or sessions of the application |

**Find:** List new classes that extend `SocketPrincipalSource` or `AuthnCredentialSource`, and read what credential they take.
**Break:**
- an own source that reads a bearer token, an API key or a session id of `@spinajs/authn`;
- a handler or a connect hook that checks a token and keeps the user in `conn.data`;
- a subclass of a registered source with the same `name`, without `DI.unregister` of the original. Two sources with one name make
  the server refuse every handshake.
**Not a break:** a source that returns no principal and only refuses, for example by `handshake.address`.
**Source:** `docs/http-socket/08-principal-sources.md`, "Services and extension points";
`docs/http-socket/recipes/02-authenticate-connections-and-close-revoked-ones.md`, "Variations".

### HTTP-SOCKETAUTH-02 (block): a source answers `null` for a credential that is not its own, and throws for a wrong one

**Why:** A throw stops all sources behind it, so clients with another credential cannot connect. `null` for a wrong credential
lets the client in without a user when `http.socket.auth.required` is false.
**Find:** Read each path of `authenticate()`: credential missing, unknown, revoked, store not reachable.
**Break:**
- a throw when the credential is missing or has another form;
- `null` for an unknown, expired or revoked credential of this source;
- a principal of the type `system` or `unattended`, or one with `authenticated: true` before the credential was compared;
- the reason in the message, such as "user is disabled", when the caller is not yet known.
**Not a break:** `null` for a session cookie that is pending, unknown or expired, as on http: a browser sends its cookie always,
and a token can still be tried.
**Source:** `docs/http-socket/08-principal-sources.md`, "How it works", "Important behaviour", "Best practices".

    if (typeof token !== 'string') throw new AuthenticationFailed('no token');  // bad: locks out other clients
    if (typeof token !== 'string') return null;                                 // good

### HTTP-SOCKETAUTH-03 (block): what the client writes in the handshake is a claim until it is checked

**Why:** `auth`, `query`, headers and raw cookies come from the client. A tenant or user id taken from there gives access to the
data of others. Addresses with a query end up in logs of proxies.
**Find:** Look for `handshake.auth`, `handshake.query`, `handshake.headers`, `handshake.cookies`, `handshake.peerAddress` and the
same on `conn.handshake`. Follow each value to its use.
**Break:**
- a token or another secret is read from `handshake.query`;
- a user id, role, tenant or workspace from `handshake.auth` is used with no check that the principal belongs to it;
- another field is read with a cast, and no check of its type and length;
- a value of `handshake.cookies` is used as a session with no check of its signature;
- the client address is read from `X-Forwarded-For` or `peerAddress`, for a limit or a rule. Use `handshake.address`.
**Not a break:** a language or an application version, compared with a list; a secret that is looked up in a store.
**Lint covers:** reads of `X-Forwarded-*` by a literal name (`no-unchecked-client-address`); it does not see `peerAddress`.
**Source:** `docs/http-socket/08-principal-sources.md`, "Client address", "Important behaviour", "Patterns and antipatterns";
`docs/http-socket/18-connection-context.md`, "`SocketConnectionContext`: a context of your own".

### HTTP-SOCKETAUTH-04 (block): `revalidate()` tells "revoked" from "cannot ask now"

**Why:** `'invalid'` closes the socket at once. When a short fault of the store gives it, every client is dropped and connects
again at the same time.
**Find:** Read `revalidate()` of each changed source. A source without one authenticates the handshake again.
**Break:**
- a `catch` that leads to `'invalid'` or `false`;
- `'valid'` or `'unavailable'` for a credential that is surely gone;
- no comparison of the found identity with `principal`;
- no own `revalidate()` in a source whose credential works only once, such as a ticket: the second check refuses it;
- no own `revalidate()` in a source whose store can be unreachable, when its `authenticate()` turns that into
  `AuthenticationFailed`.
**Not a break:** a throw from the store that is not caught: the guard reads it as `'unavailable'`. A source that asks
`AuthnService`, which answers a fault of its store like a wrong credential: that belongs to `@spinajs/authn`, name it under "For
other areas".
**Source:** `docs/http-socket/09-revalidation.md`, "How it works", "Best practices", "Patterns and antipatterns",
"Credentials that work once".

    const ok = await this.Store.isActive(principal.id).catch(() => false);      // bad
    return ok ? 'valid' : 'invalid';

    try { return (await this.Store.isActive(principal.id)) ? 'valid' : 'invalid'; }   // good
    catch { return 'unavailable'; }

### HTTP-SOCKETAUTH-05 (block): a check again keeps the expiry and the session right

**Why:** The expiry of the old principal stays when the answer is a plain `'valid'`, and the socket closes while the credential is
good. A session that each check extends never ends in an open tab that nobody uses.
**Find:** For a source that sets `ceiling.expiresAt` or reads a session, read what `revalidate()` returns and what it writes.
**Break:**
- the source loads a fresh expiry or fresh rights and returns only `'valid'`. Return `{ status: 'valid', principal }`;
- the new principal has another `type` or `id`: the guard closes the connection;
- a session is extended without a look at `check.active`;
- a credential with an end date, and no `ceiling.expiresAt` in the principal, when `revalidateMs` can be 0.
**Not a break:** `'valid'` from a source whose principal never changes.
**Source:** `docs/http-socket/09-revalidation.md`, "Important behaviour", "Best practices",
"`revalidate()`: slide a session only for active clients".

### HTTP-SOCKETAUTH-06 (fix): a revoke that must act at once also closes the open sockets

**Why:** A socket is checked again every `http.socket.auth.revalidateMs`, 60 seconds by default. Until then a blocked user still
sends commands and reads pushes.
**Find:** For new code that blocks a user, revokes a device or ends all sessions, look whether the text or the interface promises
an immediate effect, and whether the credential is used on sockets.
**Break:**
- nothing closes the sockets, and the promise is there;
- a loop over `hub.Connections` to find the sockets of the user: it misses other instances. Use
  `hub.connectionsIn(principalRoom(principalKey(principal)))` and `hub.disconnect(id, 'unauthenticated')`;
- another reason than `unauthenticated`: the client does not ask for a new sign-in;
- `hub.disconnect` before the revoke is saved: the client connects again with the old credential.
**Not a break:** no code for it when up to one `revalidateMs` is accepted.
**Source:** `docs/http-socket/recipes/02-authenticate-connections-and-close-revoked-ones.md`, "Steps";
`docs/http-socket/09-revalidation.md`, "How it works".

### HTTP-SOCKETAUTH-07 (block): the settings of the handshake fit the kind of credential

**Why:** A browser sends cookies with a socket that any site opens. The check of the origin is the only protection against it.
**Choices:** `http.socket.auth.required: true` when every socket needs a user, `false` when some commands are open to all.
`transports: ['websocket']` when a source reads cookies, or with several instances without sticky sessions; both transports when
clients behind old proxies need polling.
**Find:** In a changed `http.socket` configuration read `auth`, `cors.origins` and `transports`, and which sources are loaded.
**Break:**
- `cors.origins` with an origin that the application does not own, or a list built from a header or a value of the request;
- the session cookie source with polling allowed and no reason for it. Each import from `@spinajs/authn-http/socket` loads this
  source, also when the code takes only `Authenticated` from it;
- `auth.revalidateMs: 0` in an application where a credential can be revoked;
- an application with only signed-in users and no `auth.required: true`.
**Not a break:** `revalidateMs: 0` in a test. An override of `ioOptions()` is in `HTTP-SOCKETRUN-02`.
**Source:** `docs/http-socket/08-principal-sources.md`, "Origins", "Best practices"; `docs/http-socket/01-socket-server.md`,
"Best practices"; `docs/http-socket/09-revalidation.md`, "Configuration".

### HTTP-SOCKETAUTH-08 (block): sources, guards and the session import are loaded before `SocketServer` resolves

**Why:** The list of sources is read once. A source that comes later is never asked, and the client is refused or has no user. No
error says so.
**Find:** For a new source or `import '@spinajs/authn-http/socket'`, find the resolve of `SocketServer` in the start of the
application. Read the decorators of the class.
**Break:**
- the import or `DI.register` runs after the resolve;
- `@NewInstance()` on a `SocketPrincipalSource`: the list leaves it out;
- `@Injectable()` without the token `SocketPrincipalSource`;
- `@spinajs/authn-http` loaded after the resolve: the server keeps the plain `RealIp` and ignores `authn.http.trustProxy`.
**Source:** `docs/http-socket/08-principal-sources.md`, "Important behaviour", "Client address".

### HTTP-SOCKETAUTH-09 (block): a subclass of the principal guard only adds to it

**Why:** The guard closes expired and revoked connections and stops their pushes. Without the call of the parent they stay open.
**Find:** Open each class that extends `SocketPrincipalGuard`.
**Break:**
- `close()` that does not call `super.close()`, or sends its notice after it: the connection is closing then, and the notice is
  not sent;
- `restorable()` that returns `true` without `super.restorable(data)`;
- the subclass is not registered as `SocketPrincipalGuard`.
**Source:** `docs/http-socket/09-revalidation.md`, "`SocketPrincipalGuard`: tell the client why before closing";
`docs/http-socket/14-shutdown-and-recovery.md`, "`SocketPrincipalGuard`: no recovery for one kind of client".

## Context of a connection

### HTTP-SOCKETAUTH-10 (block): a value that all calls of a connection need comes from a checked connection context

**Why:** The context is set once and is in the store of each call. A wrong value, such as a tenant that was not checked, then is
in every query of the connection.
**Choices:**

| Value | Place |
| --- | --- |
| Fixed at connect, read by services | A key of a `SocketConnectionContext` |
| The tenant | `import '@spinajs/tenancy-http/socket'` |
| Changes while the socket is open, read by handlers | `conn.data` |
| Of one command only | `ctx.storage`, set in a middleware |
| Who the caller is | The principal |

**Find:** Open each class that extends `SocketConnectionContext`. Read where the value comes from, the key names and what it
throws.
**Break:**
- an own context that sets the tenant, or a key that another package already sets. Two contexts with one key refuse every
  handshake;
- a key with the name of a fixed one: `Principal`, `AuthnPrincipal`, `requestId`, `traceId`, `spanId`, `realIp`, `connectionId`,
  `clientId` or `socketCall`. The fixed value wins;
- a class instance, a `Map` or a model as the value: with an adapter that stores sessions outside the process, a recovered
  connection gets it back without its methods;
- a plain `Error` to refuse: the client reads `internal`. Throw a `SocketException` with `forbidden` or `not_found`;
- a value that can become invalid, such as a membership, without `restorable()`: a recovered connection skips `establish()`;
- a slow remote call in `establish()`, which delays each connect;
- handlers that count on a tenant, with `@spinajs/tenancy-http/socket` and no `requireTenant()`, policy or `scopeOf()` override: a
  client that names no tenant is connected without one.
**Source:** `docs/http-socket/18-connection-context.md`, "Important behaviour", "Best practices";
`docs/tenancy-http/03-sockets.md`, "Important behaviour".

## Policies and rights

### HTTP-SOCKETACCESS-01 (block): every command and event has a guard, and the default stays `deny`

**Why:** With `http.socket.access.default: 'allow'` a new handler with a forgotten guard is open to everybody.
**Find:** List the new handlers. For each one find the guard on the method, on the class or on the base class. Look for
`access.default` in the configuration.
**Break:**
- `access: { default: 'allow' }`, in a package or in an application;
- a handler that the lint rule cannot judge because its guard is on a base class in another file, and there is none;
- a policy whose `execute` always passes, added only to satisfy the check, on a handler that changes data or reads protected data;
- a hook that counts on the policies of the class: hooks run none.
**Not a break:** an open command with a policy that says so by its name, when its data is public; `'allow'` in an application whose
pull request says that it is still adding its policies. The start lists the open handlers as a warning.
**Lint covers:** a handler with no guard in the same class, in the code of packages (`require-socket-access`).
**Source:** `docs/http-socket/10-policies-and-access.md`, "How it works"; `docs/http-socket/02-controllers.md`,
"Important behaviour".

### HTTP-SOCKETACCESS-02 (block): the guard fits the question

**Why:** `Authenticated` only says that somebody is signed in. On a command with an id of a record it lets each user read the
records of all others.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `@SocketAccess('doc:read', { resource })` | A right on one record | |
| `@SocketAccess('doc:list')` and `.accessible()` in the handler | A list of what the caller may see | A record by id |
| `@SocketPolicy(Authenticated)` | Every signed-in user may do it, or an application without authz | A record that belongs to somebody |
| `NoImpersonationPolicy`, `NoTokenAuthPolicy`, `MfaSatisfied`, `NotLoggedPolicy` | How the caller signed in | Rights |
| An own `BasePolicy` | A fact of the connection, such as the version of the client | A role or a permission |
| `{ also: [Policy] }` in `@SocketAccess` | A right and a fact together | |

**Find:** For each guarded handler read which id the payload has, and whose record it is. When an http route does the same work,
compare its `@Access`.
**Break:**
- only `Authenticated`, and the handler loads a record by an id from the payload with no check of its own;
- an own policy that compares a role name or asks for a permission;
- the same service behind an http route with another permission, or with a `resource` that the socket command does not have.
**Not a break:** a handler that reads only records of `conn.principal`.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Decorators", "Services and extension points", "Best practices";
`.claude/skills/using-authz/SKILL.md`, "Rules".

    @Command('remove')                                                         // bad
    @SocketPolicy(Authenticated)
    public async remove(@Payload() req: { id: string }) { await this.Docs.remove(req.id); }

    @Command('remove', { schema: IdSchema })                                   // good
    @SocketAccess('doc:delete', { resource: fromPayload('id', 'doc') })
    public async remove(@Payload() req: { id: string }) { await this.Docs.remove(req.id); }

### HTTP-SOCKETACCESS-03 (block): several guards mean what the author wanted

**Why:** Guards at one place are alternatives. A second `@SocketPolicy` that should restrict more opens the command to more
callers.
**Find:** For each handler with more than one guard write down the sentence: the class and the method must both pass; decorators
at one place are "or"; members of one list are "and"; several permissions in one `@SocketAccess` are "any of".
**Break:**
- two `@SocketPolicy` at one place, where both must hold. Use `@SocketPolicy([A, B])`;
- `@SocketAccess(['doc:read', 'doc:share'])`, where the caller needs both;
- options of constructors that differ in `@SocketPolicy([A, B], ...options)`: all members get the same ones. Use
  `@SocketPolicyGroup`;
- a guard whose `isEnabled` is false on a socket, next to a guard at the other place: it is left out, and only the other one is
  checked.
**Lint covers:** a policy beside `@SocketAccess` at the same place (`no-policy-beside-access`).
**Source:** `docs/http-socket/10-policies-and-access.md`, "How it works", "Decorators".

### HTTP-SOCKETACCESS-04 (block): the resource of a rule is the record that the handler works on

**Why:** Without a resource only the type is checked. A grant for one document then opens the command for all, when the handler
does not filter.
**Find:** For each `@SocketAccess` compare `resource` with the ids that the handler uses.
**Break:**
- no `resource`, and the handler loads one record by id or returns a list without `.accessible()`;
- the rule checks one id, and the handler uses another one from the payload, such as a parent or a list of ids;
- an extractor that returns an ORM object which was never loaded: its default values are read as the row. Return `{ type, id }`;
- an own extractor that only reads an id from the payload. `fromPayload(path, type)` also refuses a missing id;
- `conditional: 'action'`, and the handler does not apply the condition in `storage.AuthzDecision`;
- a create with no check on the parent.
**Not a break:** an extractor that reads `conn.data`, when the value was checked at the time it was set.
**Source:** `docs/http-socket/10-policies-and-access.md`, "`SocketResourceExtractor`: the resource from connection state",
"Important behaviour", "Best practices"; `.claude/skills/using-authz/SKILL.md`, "Rules".

### HTTP-SOCKETACCESS-05 (block): a handler with its own `@SocketAccess` repeats the options of the class rule that it needs

**Why:** Options belong to one rule. A handler with its own rule loses the `fields`, `allowAnonymous` and `unfilteredInput` of the
class. A lost `fields` shows hidden fields.
**Find:** Look for classes with `@SocketAccess(..., { fields | allowAnonymous | unfilteredInput })`, and handlers in them or in
subclasses with their own `@SocketAccess`.
**Break:** the class rule has `fields: 'filter'` and the rule of the handler has no `fields`, on a command that returns a record;
the class allows anonymous callers, and the handler should but does not say so.
**Not a break:** a handler that returns only an id or a count.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Important behaviour", "Patterns and antipatterns".

### HTTP-SOCKETACCESS-06 (block): a command that returns or writes protected fields says how they are filtered

**Why:** Nothing is removed from a result by default, not even the fields that the domain marks as never readable.
**Choices:** `fields: 'filter'` for a record or the chunks of a stream; `fields: 'filter-rows'` for a list read through
`.accessible()`, where rows have different rights; `redact()` in the handler for `{ items, total }`; `fields: 'none'` when the
handler builds the result field by field.
**Find:** For each command that returns a model, compare with the http route of the same record and with the grants of its type.
For input look for `unfilteredInput` and for commands that write the payload with no `@SocketAccess`.
**Break:**
- a model with restricted or `neverRead` fields is returned without `fields`;
- `fields: 'filter'` on `{ items, total }`: the filter reads it as one record;
- a command that writes payload fields with `@SocketPolicy` only, in an application with limits on fields to write;
- `unfilteredInput` with a reason that is not about this payload.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Important behaviour", "Best practices";
`docs/http-socket/recipes/03-authorize-commands-with-permissions.md`, "Pitfalls"; `.claude/skills/using-authz/SKILL.md`, "Rules".

### HTTP-SOCKETACCESS-07 (block): a policy on a socket reads only what a socket call has

**Why:** A policy that was written for http finds no session and no user on a socket. It then refuses everybody, or lets everybody
in.
**Find:** For each policy in `@SocketPolicy` or `also`, read its `execute`. A socket call has `storage`, `socketConnection`,
`headers`, `ip`, `body` and `params` with the payload.
**Break:**
- `NoSession`, `FreshAuth`, `FreshMfa` or `PendingMfaEnrolment`, or an own policy that reads `storage.AuthnSession`. `NoSession`
  always passes on a socket;
- an import of these policies from `@spinajs/authn-http` for a socket controller, where `@spinajs/authn-http/socket` has the
  fitting ones;
- a policy that reads `req.user`, `req.query`, `req.session` or the response;
- a policy that uses `body` as if it was validated: policies run before the schema.
**Not a break:** a policy for both transports that leaves in `isEnabled(route)` when `route.Type` is not `'socket'`, next to
another guard.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Important behaviour", "`BasePolicy`: a socket-aware policy";
`docs/authn-http/18-socket-sessions.md`, "Policies for socket controllers".

### HTTP-SOCKETACCESS-08 (block): changed rights reach the client through the change bus

**Why:** An own push reaches only the clients of one instance, or is missed when rights change in another place.
**Find:** Look for `authz.changed`, `AUTHZ_CHANGED_EVENT`, `SocketAccessPushTransport` and pushes next to calls of `AuthzAdmin`.
**Break:**
- `emit('authz.changed', ...)` in code of a feature, or an own event with the same meaning;
- a second transport that replaces `SocketAccessPushTransport` without `DI.unregister` of it: each client gets the news twice;
- a room name `principal:...` written by hand. Use `principalRoom(principalKey(principal))`.
**Not a break:** a business event, such as "you were added to the board", next to the change of rights.
**Source:** `docs/http-socket/11-access-change-push.md`, "Important behaviour", "Best practices", "Patterns and antipatterns".

## Changes inside the package

For pull requests that change `packages/http-socket/src`, `packages/authn-http/src/socket` or the socket files of
`packages/tenancy-http/src`.

### HTTP-SOCKETAUTH-20 (block): the origin is checked before anything reads a credential

**Why:** Otherwise a page of another site can use the cookie of the user, or test credentials and count failures against a user.
**Find:** In `server.ts` read the order of the handshake: cross-site refusal, origin, protocol and `clientId`, `identify()`,
contexts. Do the same for a connection that is recovered, because it skips the handshake middleware.
**Break:**
- a source, a context or a database read moves before `isAllowedOrigin()`;
- `Origin: null` is allowed, a wildcard is accepted, or `Host` is replaced with a forwarded header;
- a refusal says which part of the credential was wrong. The client reads `authentication failed` only;
- a way to connect that skips the origin check.
**Source:** `docs/http-socket/08-principal-sources.md`, "How it works", "Origins", "Important behaviour".

### HTTP-SOCKETAUTH-21 (block): recovery restores a connection only after the checks of a handshake

**Why:** A recovered connection skips the handshake and gets the messages that it missed. A revoked user would read them.
**Find:** In `server.ts`, `principal-guard.ts` and `connection-context.ts` follow the recovery. Look at what is asked before
socket.io writes the missed packets.
**Break:**
- `restorable` of the guard or `contextsAllowRecovery` is not asked, or is asked after the packets;
- `clientId` or the principal is taken from the new handshake in place of the stored state;
- hooks or commands run before the principal was checked again;
- a new key in `socket.data` that a serializing adapter cannot store.
**Source:** `docs/http-socket/14-shutdown-and-recovery.md`, "Connection state recovery", "Important behaviour";
`docs/http-socket/09-revalidation.md`, "Important behaviour".

### HTTP-SOCKETAUTH-22 (block): the socket entries of `authn-http` and `tenancy-http` act as their http side

**Why:** A session that http refuses must not open a socket, and a tenant that http refuses must not either.
**Find:** When the http middleware or the socket file changes, read the other one.
**Break:**
- `packages/authn-http/src/socket/index.ts` exports a policy that reads the session;
- `SessionSocketPrincipalSource` and the http middleware read the cookie, the pending state or the slide of a session in different
  ways;
- `TenantSocketContext` admits a session or token of another tenant, or `restorable` does not check the tenant again;
- an unknown, a forbidden and an inactive tenant give different answers.
**Source:** `packages/authn-http/CLAUDE.md`, "Invariants"; `docs/authn-http/18-socket-sessions.md`, "How it works",
"Important behaviour"; `docs/tenancy-http/03-sockets.md`, "Important behaviour".

### HTTP-SOCKETACCESS-20 (block): the gate keeps its order, and fixed keys win in the store of a call

**Why:** A key of an application that replaces `Principal` would give any rights. A policy group that is dropped must not count as
passed.
**Find:** Read `callStorage` in `dispatcher.ts`, `policies.ts` and `access.ts`.
**Break:**
- keys of the context are spread after the fixed ones;
- a handler with no active group passes when the default is `deny`;
- `SocketAccessPolicy` decides in another way than `@Access` of `@spinajs/authz-http` for the same rule.
**Source:** `docs/http-socket/10-policies-and-access.md`, "How it works", "Important behaviour";
`docs/http-socket/18-connection-context.md`, "Important behaviour".

## Between subfiles

Report these to the lead, with the other file named:

- A policy for http routes that sockets use too changes what it reads. See `guards.md`.
- A `RealIp` subclass or `http.trustProxy` changes the address on sockets too. See `client-and-bots.md`.
- A caller who loses a right stays in the rooms that it joined: `authz.changed` tells the client, and the server takes nobody out
  of a room. See `socket-replies.md`.
- The cookie and the store of a session: see `session-stores.md`.

## Features without a rule

- A policy chosen by a configuration key (`@SocketPolicy('app.key')`): the start fails when the class is missing.
- Names of permissions: a wrong form fails when the module loads, an unknown one at the start. The start order that this needs is
  in `socket-durable.md`.
- `subject` of `@SocketAccess`: deprecated, `'load'` means the default.
- `SocketAccessPolicy` and `SocketPolicyGate` subclasses: the docs name them as extension points, and only a test extends one. Apply
  `HTTP-SOCKETACCESS-20` to a new one, and check that it calls `super`.
