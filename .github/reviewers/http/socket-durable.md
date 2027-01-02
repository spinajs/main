---
area: http
paths:
  - 'packages/http-socket/src/idempotency.ts'
  - 'packages/http-socket/src/stored-reply.ts'
  - 'packages/http-socket/src/queue.ts'
  - 'packages/http-socket/src/limits.ts'
  - 'packages/http-socket/src/metrics.ts'
  - 'packages/http-socket/src/schema.ts'
  - 'packages/http-socket/src/host.ts'
  - 'packages/http-socket/src/server.ts'
  - 'packages/http-socket/src/dispatcher.ts'
  - 'packages/http-socket/src/config/**'
  - 'packages/http-socket/src/stages/idempotency.ts'
  - 'packages/http-socket/src/stages/ordering.ts'
  - 'packages/http-socket/src/stages/limits.ts'
  - 'packages/tenancy-http/src/idempotency.ts'
  - 'packages/http-socket-example/src/**'
imports:
  - '@spinajs/http-socket'
  - '@spinajs/http'
  - 'socket.io'
  - '@socket.io/redis-adapter'
symbols:
  - BaseSocketController
  - SocketServer
  - SocketHttpHost
  - SocketDispatcher
  - SocketIdempotency
  - IdempotencyScopePart
  - TokenBucket
  - payloadSize
  - socketMetrics
  - createAdapter
---

# HTTP reviewer: durable socket commands, limits and operation

Covers commands that a client may send twice, limits of a connection, start and shutdown, several instances, metrics and the
configuration of the socket server. Controllers and middlewares are in `socket-handlers.md`; errors, streams and rooms in
`socket-replies.md`; who may connect and policies in `socket-access.md`; the queue of the client in `socket-client.md`. Retry
safety of http routes is in `limits.md`.

## Read first

- `../_common.md`
- Retried or ordered commands: `docs/http-socket/12-durable-commands.md`,
  `docs/http-socket/recipes/05-make-writes-survive-drops-and-reloads.md`, `docs/idempotency/README.md`
- Limits: `docs/http-socket/13-limits.md`; a limit per user: `docs/util/10-throttle.md`
- Start, host, shutdown: `docs/http-socket/01-socket-server.md`, `docs/http-socket/14-shutdown-and-recovery.md`
- Configuration and several instances: `docs/http-socket/15-configuration.md`, `docs/http-socket/17-several-instances.md`
- Metrics and spans: `docs/http-socket/16-observability.md`

## Durable commands

### HTTP-DURABLE-01 (block): a command that changes data says what happens when it comes twice or out of order

**Why:** A client sends a command again when the reply was lost. Without protection the order is placed twice. The durable queue
of the client is refused by a command that is not declared for it.
**Choices:**

| Options of `@Command` | Fits | Does not fit |
| --- | --- | --- |
| none | Reads, and writes that give the same result when they run twice | A create, a payment, a counter |
| `idempotent: true` | A write that may run only once, also with `client.durable()`: the `after` of the client keeps the order | A write that needs the one before it, sent without `durable()` |
| `idempotent: true, ordered: 'client'` | The same for many dependent writes in a row: a write waits in the queue, and is not refused and sent again | Commands that do not depend on each other and are slow: each waits for the one before |
| `ordered: 'connection'` | Steps that depend on each other while one socket is open | After a reconnect the order is gone |

**Find:** For each new or changed command read what the handler writes. Search clients and the contract in the pull request for
the name in `client.durable(` or with `idempotencyKey`.
**Break:**
- a command that is sent with `durable()` and is not `idempotent`: the server refuses every one;
- a create, a payment, a message or a counter that a client may send again, with no `idempotent`;
- a `Map` or a table of request ids in the package, to find a second call. Use `idempotent: true`.
**Not a break:** no option on a write that sets a value to what the payload says; a unique key in the database as a second
protection; `durable()` with a command that is `idempotent` and not `ordered`.
**Source:** `docs/http-socket/12-durable-commands.md`, "How it works", "Important behaviour";
`docs/http-socket-client/04-durable-commands.md`, "Server requirements";
`docs/http-socket/recipes/05-make-writes-survive-drops-and-reloads.md`, "When to use", "Steps"; root `CLAUDE.md`,
"Use what the framework has".

### HTTP-DURABLE-02 (block): the commit is the last step of an idempotent handler

**Why:** An abort or a retryable error releases the key. When the data is already saved, the next try saves it again.
**Find:** In each `idempotent` handler and the service behind it, find the place where the change is final. Read all that runs
after it.
**Break:**
- `signal.throwIfAborted()`, or a call that gets the signal, after the commit;
- a call after the commit that can throw, such as a mail or a remote service. A retryable error runs the handler again, a final
  one tells the client that nothing was saved;
- two commits in one handler, where a failure between them leaves half of the work;
- no look at the signal before the commit, in a handler that waits for something first.
**Not a break:** work after the commit that catches its own errors and writes them to the log; a job that is queued in the same
transaction.
**Source:** `docs/http-socket/12-durable-commands.md`, "Best practices", "Patterns and antipatterns".

    await this.Notes.insert(note);                                             // bad
    signal.throwIfAborted();

    signal.throwIfAborted();                                                   // good
    return this.Notes.insert(note);

### HTTP-DURABLE-03 (block): an idempotent or ordered handler ends, and its result can be stored

**Why:** A handler that never ends keeps its key and its place in the queue, and all later commands of this client wait. A result
that JSON cannot hold is answered with `internal`, and the key is released although the work was done.
**Find:** Read the return value of each handler with `idempotent`, and the waiting calls of each handler with `ordered`.
**Break:**
- a `bigint`, an object with a cycle, or a model with such a field in the result;
- a remote call without a time limit and without the signal;
- a wait for another command of the same client in an `ordered` handler;
- a secret in the result: the store keeps it for `ttlMs`.
**Not a break:** binary data in the result: it is stored and comes back as `Uint8Array`.
**Source:** `docs/http-socket/12-durable-commands.md`, "Important behaviour"; `docs/http-socket/04-command-pipeline.md`,
"Idempotency storage".

### HTTP-DURABLE-04 (block): the store of the keys fits how the application runs

**Why:** The default store is the memory of one process. After a restart, or on another instance, a command that is sent again
runs again.
**Choices for `http.socket.idempotency.service`:**

| Value | Fits | Does not fit |
| --- | --- | --- |
| `'MemoryIdempotencyStore'`, the default | Tests, one instance where a restart may forget keys | Several instances, writes that must survive a deploy |
| `'OrmIdempotencyStore'` | An application with a database | An application without one |
| `null` | The same store as `IdempotencyService` uses for http routes | `idempotency.store` set to the memory store |
| The name of an own `IdempotencyStore` | Another shared store | One that does not pass `describeIdempotencyStoreConformance` |

**Find:** Read `http.socket.idempotency`, `http.socket.adapter` and the deployment in the pull request. Look for commands with
`idempotent: true`.
**Break:**
- the memory store with an `adapter`, with text that names several instances, or with text that promises safety over restarts;
- `ttlMs` shorter than the time that a client can be offline, as the pull request or the client code gives it. The default is ten
  minutes;
- an own store with no conformance test, or one without `@Injectable(IdempotencyStore)`;
- an own store whose claim is a read and then a write, not one atomic step.
**Source:** `docs/http-socket/12-durable-commands.md`, "Configuration", "Services and extension points", "Best practices";
`docs/http-socket/17-several-instances.md`, "Configuration"; `docs/idempotency/README.md`, "Stores".

### HTTP-DURABLE-05 (block): what separates two callers is in the scope of the key

**Why:** A stored reply is given before the policies run. When a key is the same for two workspaces of one user, the second one
reads the reply of the first.
**Find:** Look for values of the connection that change what a handler reads or writes, other than the principal and the
`clientId`: a workspace, a region. Then look for an `IdempotencyScopePart`.
**Break:**
- a `SocketConnectionContext` adds such a boundary, commands are `idempotent`, and no part adds it to the scope;
- `partOf` returns the bare value, such as `acme`, with no kind before it. Write `region:acme`;
- a `SocketIdempotency` subclass whose `scope()` leaves out the principal, the `clientId` or the parts;
- commands for anonymous callers with keys that can be guessed, such as a counter: all anonymous callers share one principal.
**Not a break:** the tenant: `@spinajs/tenancy-http` adds it. A value that is in the payload: a key with another payload is
refused.
**Source:** `docs/http-socket/12-durable-commands.md`, "`IdempotencyScopePart`: scope keys by more than the principal",
"Important behaviour"; `docs/http-socket/04-command-pipeline.md`, "Idempotency before policies".

## Limits

### HTTP-SOCKETLIMIT-01 (block): a limit counts what it should protect

**Why:** The limits of `http.socket` are for one connection. A user with ten tabs has ten of them, and who guesses codes opens a
new connection for each try.
**Choices:**

| Option | Counts | Fits |
| --- | --- | --- |
| `http.socket.rate`, `maxInFlightPerConnection` | All frames of one connection | Protection of the server against one client |
| `TokenBucket` in a `SocketMiddleware`, in a `WeakMap` by connection | One command of one connection | A command that is expensive, with honest clients |
| `Throttle` of `@spinajs/util`, keyed by principal or address | Tries over all connections | Codes, passwords, invitations, messages that cost money |
| `Throttle` with a shared store | The same over all instances | The same, with several instances |

**Find:** List commands that compare a secret, send mail or SMS, call a paid service or start heavy work. Look for the limit that
covers each.
**Break:**
- such a command with only the limits of the connection;
- an own counter with a `Map` and a timer;
- a key from `handshake.auth`, `clientId` or a header: the client changes it. Use `principalKey(principal)` or `throttleIp` of
  `handshake.address`;
- a bucket in a field of a middleware with no `WeakMap`: all connections share one;
- a refusal without `retryAfterMs`.
**Not a break:** no extra limit on a command that reads or writes one record of the caller.
**Source:** `docs/http-socket/13-limits.md`, "Important behaviour", "`TokenBucket`: a stricter rate for one expensive command";
`docs/util/10-throttle.md`, "How it works", "Best practices".

### HTTP-SOCKETLIMIT-02 (block): one command does not raise a limit for all

**Why:** `http.socket.maxPayloadBytes` is for every command and event, also from clients that are not signed in. A raised limit
lets each frame take that much memory.
**Find:** Look for changed values under `http.socket`: `maxPayloadBytes`, `rate`, `maxInFlightPerConnection`,
`maxInFlightEventsPerConnection`, `streams`.
**Break:**
- `maxPayloadBytes` of many megabytes for an upload. Send the file over http, or in parts;
- `maxHttpBufferSize` set in `ioOptions()`: it is always twice `maxPayloadBytes`;
- `rate.burst` lower than what the durable queue of the client sends after a reconnect;
- `maxInFlightPerConnection` raised because handlers do not end after an abort;
- a package that changes these keys in its own configuration, for the whole application.
**Not a break:** lower limits; a higher `maxPayloadBytes` for the largest real command, with a number in the text.
**Source:** `docs/http-socket/13-limits.md`, "How it works", "Best practices", "Patterns and antipatterns".

## Start, shutdown and operation

### HTTP-SOCKETRUN-01 (block): the parts start in the order that the checks need

**Why:** With a wrong order middlewares do not run, and the start does not check the permissions of `@SocketAccess`. Most of this is
only a warning in the log, or nothing.
**Find:** In the start of the application find: the configuration, the imports of middlewares, the resolve of `HttpServer`, the
resolve of `SocketServer`, `http.start()`. Late controllers are in `HTTP-SOCKET-04`, late principal sources in
`HTTP-SOCKETAUTH-08`.
**Break:**
- the import of a global middleware runs after `DI.resolve(SocketServer)`;
- `http.start()` runs before `DI.resolve(SocketServer)` in an application with `@spinajs/authz-http`;
- a push in `resolve()` of a service that can run before `SocketServer` is there: the hub throws then;
- an own `SocketHttpHost` for an application that already runs `@spinajs/http` on the same port.
**Not a break:** an own `SocketHttpHost` for another port or another certificate; a `SocketConnectionContext` that is registered
later, before `http.start()`: it is asked on each handshake.
**Source:** `docs/http-socket/01-socket-server.md`, "Important behaviour", "Best practices";
`docs/http-socket/07-rooms-and-push.md`, "Important behaviour"; `docs/http-socket/10-policies-and-access.md`, "Boot checks".

### HTTP-SOCKETRUN-02 (block): a subclass of the server keeps what the parent sets

**Why:** `ioOptions()` has the check of the origin, the size limit and recovery. An option object without them opens the server
for other sites.
**Find:** Open each class that extends `SocketServer` or `SocketDispatcher`.
**Break:**
- `ioOptions()` without `...super.ioOptions()`, or with `allowRequest`, `cors` or `maxHttpBufferSize` after it;
- `identify()` or `connectionContext()` that does not call `super` and does not do the same checks;
- `shutdown()` that does not return `super.shutdown()`, or fails on the second call;
- `observe()` without `super.observe(...)`: the metrics stop;
- an override for a value that `http.socket` already has as a key.
**Source:** `docs/http-socket/01-socket-server.md`, "`SocketServer`: extra socket.io options";
`docs/http-socket/14-shutdown-and-recovery.md`, "Services and extension points"; `docs/http-socket/16-observability.md`,
"Services and extension points".

    return { cors: { origin: '*' }, perMessageDeflate: true };                 // bad
    return { ...super.ioOptions(), perMessageDeflate: true };                  // good

### HTTP-SOCKETRUN-03 (block): the process ends through the shutdown of the server

**Why:** Without it running commands are cut off, and clients see a broken connection in place of "come back in five seconds".
Direct calls of socket.io also close the clients of other instances.
**Find:** Look for `process.exit`, signal handlers, `.Io`, `io.close`, `disconnectSockets`, and the keys `drainMs` and
`http.shutdownTimeout`.
**Break:**
- `process.exit()` in a signal handler, with no `await` of `HttpServer.stop()` or `DI.dispose()` before it;
- `io.close()` or `io.disconnectSockets()` in application code;
- `drainMs` plus 3000 is not lower than `http.shutdownTimeout`: the http server closes the sockets in the middle of the wait;
- a handler that waits longer than `drainMs`, ignores its signal and is not `idempotent`, for work that must not be lost.
**Not a break:** `drainMs: 0` in tests.
**Source:** `docs/http-socket/14-shutdown-and-recovery.md`, "How it works", "Configuration", "Best practices",
"Patterns and antipatterns"; `docs/http-socket/15-configuration.md`, "Best practices".

### HTTP-SOCKETRUN-04 (block): an application with several instances sets all four shared parts

**Why:** Each part repairs another gap. With only the adapter pushes arrive, but commands run twice and changed rights are missed.
**Choices:**

| Part | Setting |
| --- | --- |
| Rooms and pushes | `http.socket.adapter` |
| Keys of commands | `http.socket.idempotency.service`: `'OrmIdempotencyStore'`, `null` or another shared store |
| Changed rights | `authz.bus.service: 'QueueChangeBus'` of `@spinajs/authz-queue` |
| One client on one instance | `transports: ['websocket']`, or sticky sessions. With `ordered: 'client'` sticky by user also with websocket |

**Find:** When the pull request adds an adapter, a second instance or `ordered: 'client'`, read these settings.
**Break:**
- one of the first three is missing, and the application uses the feature;
- `adapter` is a name such as `'redis'`. It takes the constructor or factory of a socket.io adapter, `createAdapter(pub, sub)`.
  The schema does not check this key, and the server fails when it starts;
- polling is allowed, and nothing says that sessions are sticky;
- a service that keeps rooms, members or counters of connections in memory and answers for all instances;
- an own pub/sub for pushes next to the adapter.
**Not a break:** an application with one instance and the defaults.
**Source:** `docs/http-socket/17-several-instances.md`, "How it works", "Configuration", "Best practices";
`docs/http-socket/11-access-change-push.md`, "Important behaviour".

### HTTP-SOCKETRUN-05 (block): text from the client is no metric label, span name or error text in a span

**Why:** Each new name makes a new time series, so a client can fill the memory of the metrics store. Payloads and messages in
spans show personal data to everybody who reads traces.
**Find:** Read new metrics, spans and log lines in handlers, middlewares and `SocketDispatcher` subclasses.
**Break:**
- `ctx.request.name`, an event name, a `clientId` or a payload value as a label or in a span name. Use
  `ctx.handler?.fullName ?? SOCKET_UNKNOWN_COMMAND`;
- a payload, an argument or `error.message` in a span attribute or at info level in the log;
- an own metric that counts or times commands by name: `socket_commands_total` and `socket_command_duration_seconds` do this;
- a metric call in `onBefore` that can throw and so refuses the command.
**Not a break:** the sent name as a log field or in the attribute `spina.socket.command`.
**Lint covers:** some names and labels that are built from text (`bounded-names-and-labels`); it does not see `ctx.request.name`.
**Source:** `docs/http-socket/16-observability.md`, "How it works", "Patterns and antipatterns".

## Changes inside the package

For pull requests that change `packages/http-socket/src`.

### HTTP-DURABLE-20 (block): an outcome is recorded once, before the next command of the queue starts

**Why:** The next command asks whether the one before it is done. When the record comes later, it is refused. A record after an
abort can store a wrong outcome for work that is still running.
**Find:** In the idempotency and ordering stages follow `addOutcomeRecorder`, `recordOutcome`, `detachOutcome` and `drainGrace`
for: success, final error, retryable error, abort while waiting, abort after the handler started, a lost lease, an error with
`crash: true`.
**Break:**
- the place in the queue is given back before the record;
- a retryable error, `unauthenticated` or an abort before the start is stored, or a final error releases the key;
- an abort by shutdown after `ctx.handlerStarted` releases the key: the handler may have saved its change;
- a live reply that differs from the stored one;
- a new kind of result, such as a stream, that is stored.
**Source:** `docs/http-socket/12-durable-commands.md`, "How it works", "Important behaviour";
`docs/http-socket/04-command-pipeline.md`, "Idempotency storage".

### HTTP-DURABLE-21 (block): a stored reply goes only to who ran the command, for the same request

**Why:** It is given before the policies run. Who gets a reply of another caller reads data without a check.
**Find:** Read `scope()` in `idempotency.ts` and the fingerprint. Look at how principals with limited rights are keyed.
**Break:**
- the scope loses the principal, the `clientId` or a part, or no longer uses `idempotencyPrincipal()`: a limited token then reads
  the reply of the full session;
- the command name or the payload leaves the fingerprint;
- a key is claimed or a reply is read before the authentication stage;
- the key of the client, in place of its hash, in a log, a span or the store of the call.
**Source:** `docs/http-socket/04-command-pipeline.md`, "Idempotency before policies"; `docs/http-socket/12-durable-commands.md`,
"How it works", "Important behaviour".

### HTTP-SOCKETLIMIT-20 (block): each frame pays, and a place is free only when the work has ended

**Why:** A frame that costs nothing, or a place that is free after a cancel, lets one client start unlimited work or fill the log.
**Find:** Follow a new kind of frame, or a new early refusal, in `dispatcher.ts` from its arrival.
**Break:**
- a check, a log line or a lookup before the rate token is taken, also for broken frames and frames without an acknowledgement;
- the place of a command or an event is given back at the abort. Places of streams are in `HTTP-STREAM-20`;
- a refusal for size that is retryable;
- a default of `maxInFlightEventsPerConnection` lower than `rate.burst`.
**Source:** `docs/http-socket/13-limits.md`, "How it works", "Important behaviour"; `docs/http-socket/04-command-pipeline.md`,
"Important behaviour".

### HTTP-SOCKETRUN-20 (block): shutdown closes only what belongs to this server

**Why:** The http server belongs to the host, and the adapter reaches the clients of other instances. A restart of one instance
must not drop the others.
**Find:** Read `shutdown()` and `dispose()` in `server.ts` and each new listener or timer.
**Break:**
- `io.close()`, `io.disconnectSockets()` without `io.local`, or a close of the host server;
- a new listener on the host server or a timer that shutdown does not remove;
- a second call that starts a second shutdown;
- a wait without an end, or longer waits that do not change the check of `drainMs` against `http.shutdownTimeout`.
**Source:** `docs/http-socket/14-shutdown-and-recovery.md`, "Graceful shutdown", "Important behaviour";
`docs/http-socket/01-socket-server.md`, "Important behaviour".

### HTTP-SOCKETRUN-21 (fix): a new configuration key has a default in the schema and a line in the docs

**Why:** `null` and `false` are read as 0, which turns a protection off without a word.
**Find:** For each new key under `http.socket` read `schema.ts`, `interfaces.ts` and `docs/http-socket/15-configuration.md`.
**Break:**
- no default in the schema, or a default in the code that reads the key;
- a time or count that takes `null` or a boolean, next to keys that refuse them;
- a time above 2^31-1 milliseconds is not refused: the timer then fires at once;
- no line in `docs/http-socket/15-configuration.md`.
**Source:** `docs/http-socket/15-configuration.md`, "Configuration", "Important behaviour";
`.claude/skills/using-configuration/SKILL.md`, "Rules".

## Between subfiles

Report these to the lead, with the other file named:

- One `IdempotencyScopePart` serves http routes and sockets: it reads `req.storage` there and the connection context here. See
  `limits.md`.
- `rate.burst`, `ttlMs` and the durable queue of the client depend on each other. See `socket-client.md`.
- A graceful shutdown starts in `HttpServer`. See `server.md`.

## Features without a rule

- Wrong values in `http.socket`: the configuration schema fails the start, except for `adapter` (`HTTP-SOCKETRUN-04`).
- `http.socket.path`, `pingInterval`, `pingTimeout`: nothing to choose but the value.
- `recovery.maxDisconnectionMs`: a number; what recovery restores is in `socket-access.md` and `socket-handlers.md`.
- `socketMetrics()`, `observeCommand()`, `observeStream()`, `trackConnection()`: only the package itself and its tests call them. An
  own transport that does is free code; `HTTP-SOCKETRUN-05` applies to its labels.
