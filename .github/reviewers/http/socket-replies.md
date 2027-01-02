---
area: http
paths:
  - 'packages/http-socket/src/errors.ts'
  - 'packages/http-socket/src/stream.ts'
  - 'packages/http-socket/src/hub.ts'
  - 'packages/http-socket/src/connection.ts'
  - 'packages/http-socket/src/push-name.ts'
  - 'packages/http-socket-common/src/errors.ts'
  - 'packages/http-socket-example/src/**'
imports:
  - '@spinajs/http-socket'
  - '@spinajs/http-socket-common'
  - 'socket.io'
symbols:
  - BaseSocketController
  - SocketException
  - codeMapping
  - SocketErrorMapping
  - SocketErrorMapper
  - HandleSocketException
  - SocketHub
  - SocketConnection
  - SocketServer
  - principalRoom
---

# HTTP reviewer: socket errors, streams and push

Covers what a socket server sends: errors of a command, stream replies, rooms and push. Controllers, arguments and middlewares are
in `socket-handlers.md`; who may connect and policies in `socket-access.md`; limits, shutdown and several instances in
`socket-durable.md`; the wire protocol and the client in `socket-client.md`. The same exceptions on http are in `errors.md`.

## Read first

- `../_common.md`
- Errors: `docs/http-socket/05-error-mapping.md`, `docs/http-socket-common/04-error-codes.md`,
  `docs/http-socket-common/05-custom-socket-exceptions.md`
- Streams: `docs/http-socket/06-stream-replies.md`, `docs/http-socket/recipes/04-stream-a-large-result.md`
- Rooms: `docs/http-socket/07-rooms-and-push.md`, `docs/http-socket/recipes/01-push-live-updates-to-a-room.md`

## Errors

### HTTP-SOCKETERROR-01 (block): a failure that the client can handle has its own code

**Why:** A plain `Error` is answered with `internal`. The client cannot tell a missing record from a crash, and each one is an
error in the log of the server.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| A class of `@spinajs/exceptions`, such as `ResourceNotFound` | Code that http routes use too | A code, `details` or a wait time that only sockets have; `ConcurrencyConflict`, `LimitExceeded` and `CodedHttpException`, which have no mapping here |
| `new SocketException(code, message, { details, retryable, retryAfterMs })` | Code for sockets only | A service that http uses: http does not know it |
| A subclass of `SocketException` | One domain error with fixed code, thrown in several places | |
| `SocketErrorMapping` with `@HandleSocketException(X)` or `codeMapping(code)` | An exception that you do not own, or one of both transports | A class that already extends a mapped one with the right code |
| `SocketErrorMapper` subclass | Reporting internal errors to another system | One exception |

**Find:** List each new `throw` that a handler, policy, argument or middleware can reach.
**Break:**
- `throw new Error(...)` for a case that correct clients meet: missing, not allowed, already done, too many;
- a service that http routes also use throws `SocketException`;
- a handler lets `ConcurrencyConflict`, `LimitExceeded` or a `CodedHttpException` of a service go out with no
  `@HandleSocketException` for it: http answers 409 or 413, the socket answers `internal`;
- a domain exception with fields that the client needs, and no mapping. The mapping of its parent class sends only `error` and
  `fields`;
- a `SocketErrorMapper` subclass that drops `errorId` or does not call `super`.
**Not a break:** a plain `Error` for a fault of the code or a broken setting: `internal` is right.
**Source:** `docs/http-socket/05-error-mapping.md`, "How it works", "Best practices", "Patterns and antipatterns";
`docs/http-socket-common/05-custom-socket-exceptions.md`, "How it works", "Best practices".

### HTTP-SOCKETERROR-02 (block): `retryable` is true only when the same message can succeed later

**Why:** The queue of the client sends a retryable command again. One that can never succeed blocks the commands behind it, and a
retryable error also releases the idempotency key, so work that was done runs twice.
**Find:** Look for `retryable`, `retryAfterMs` and the codes `deadline_exceeded`, `resource_exhausted` and `unavailable`, which
are retryable when `retryable` is not given.
**Break:**
- `resource_exhausted` for a payload, quota or plan limit that time does not change, without `retryable: false`;
- `retryable: true` with `invalid_argument`, `forbidden` or `not_found`, or with `failed_precondition` for a state that does not
  end by itself;
- a retryable error thrown after the handler has saved its change.
**Not a break:** `unavailable` for a dependency that is down; `resource_exhausted` with `retryAfterMs` for a rate limit;
`failed_precondition` with `retryable: true` and `retryAfterMs` for a lock that ends soon.
**Source:** `docs/http-socket/05-error-mapping.md`, "Best practices"; `docs/http-socket-common/04-error-codes.md`, "Error codes";
`docs/http-socket/12-durable-commands.md`, "Best practices"; `docs/http-socket-common/05-custom-socket-exceptions.md`,
"`SocketException`: custom implementation".

    throw new SocketException('resource_exhausted', 'plan limit reached');                        // bad
    throw new SocketException('resource_exhausted', 'plan limit reached', { retryable: false });  // good

### HTTP-SOCKETERROR-03 (block): message and details hold nothing that the caller may not read

**Why:** Both are sent to the client in production too. Only the text of an error without a mapping is hidden there. A
`SocketException` with the code `internal` is sent with its text.
**Find:** Read the message and `details` of each new `SocketException`, and of each `map` of a `SocketErrorMapping`.
**Break:**
- the message of a caught error of the database, a driver or a remote service in `message` or `details`;
- `details` with a whole row, a permission rule, an internal path or an id from another tenant.
**Not a break:** `cause`: it is never sent.
**Source:** `docs/http-socket-common/05-custom-socket-exceptions.md`, "Important behaviour";
`docs/http-socket-common/04-error-codes.md`, "Important behaviour".

### HTTP-SOCKETERROR-04 (block): a mapping class takes no injected field

**Why:** Mappings are made with `new`. `@Autoinject` and `@Config` fields in them stay empty, `map` then throws, and the client
reads `internal`.
**Find:** Open each class with `@HandleSocketException`.
**Break:** the class has an `@Autoinject`, `@Config` or `@Logger` field, or a constructor argument; it does not extend
`SocketErrorMapping`, or has no `map(error)`.
**Not a break:** `DI.resolve()` inside `map`, when the mapping needs a service; the page names this way.
**Source:** `docs/http-socket/05-error-mapping.md`, "Important behaviour".

## Stream replies

### HTTP-STREAM-01 (block): a large or endless answer is a stream, and a stream command is not stored or ordered

**Why:** One reply with a large result fills the memory of the server and of the client. A stream cannot be stored, so the retry
options do not work with it.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| Stream reply, `async *` with `credits` of the client | Many rows, a feed for one caller, a client slower than the source | A result that a retry must repeat exactly |
| A command with `after` and `limit` in the payload | Pages that a person opens one by one | An export of the whole table |
| `SocketHub` push to a room | The same news for many | Data of one request |
| An http download | A file to save | Progress in steps |

**Find:** For each new command read how many rows or bytes the result can have with ordinary data. For each `async *` handler, and
each handler that returns a cursor or a `Readable`, read the options of `@Command`.
**Break:**
- a command returns all rows of a table that grows, with no limit;
- a loop of `conn.emit` that sends parts of one result: nothing waits for a slow client;
- `idempotent` or `ordered` on a command that returns an async iterable without `async *`. The start does not see it, and each
  call fails after the handler ran.
- `async *` with one of these options: the server does not start until the option is removed.
**Source:** `docs/http-socket/06-stream-replies.md`, "How it works", "Important behaviour";
`docs/http-socket/recipes/04-stream-a-large-result.md`, "When to use", "Pitfalls".

### HTTP-STREAM-02 (block): a stream stops when its signal aborts

**Why:** A cancel, a disconnect or a shutdown fires the signal and asks the source to close. A generator closes only at its next
`yield`. A step that waits runs on, and keeps one of the 8 stream places of the connection, so the next streams are refused.
**Find:** For each stream handler look for `@Signal()`. Follow it into the loop and into each call that waits.
**Break:**
- a live feed, or another step that can wait long between two `yield`, with no way to end when the signal aborts;
- work in rounds that does not `yield` each time, such as a search through many pages, and no test of `signal.aborted`;
- a remote call or a long query in the handler that could take the signal and does not get it;
- a cursor, a listener or a file opened in the handler, and no `finally` that closes it.
**Not a break:** no `@Signal()` in an `async *` handler whose steps are all short, such as a loop over data in memory: it closes at
the next `yield`.
**Source:** `docs/http-socket/06-stream-replies.md`, "Important behaviour", "Best practices"; `packages/http-socket/src/stream.ts`.

    public async *news() {                                                     // bad: waits for news that may never come
      for await (const item of this.Feed.listen()) yield item;
    }

    public async *news(@Signal() signal: AbortSignal) {                        // good
      for await (const item of this.Feed.listen({ signal })) yield item;
    }

### HTTP-STREAM-03 (fix): a long stream can go on from a position, in chunks of similar size

**Why:** A dropped connection ends the stream and nothing continues it. Without a position the client reads everything again.
Credit counts chunks, so one very large chunk passes every limit.
**Find:** Read the payload type of the handler and what one `yield` sends.
**Break:**
- an export, a history or a snapshot that grows with the data, with no position in the payload (`afterSeq`, `fromChunk`);
- a position with no fixed order of the rows, or one that is a row count while rows are added;
- one `yield` with all rows, or one `yield` for each tiny row of a large table.
**Not a break:** a live feed of events that are worth nothing after a drop.
**Source:** `docs/http-socket/06-stream-replies.md`, "Best practices"; `docs/http-socket/recipes/04-stream-a-large-result.md`,
"Steps", "Pitfalls".

## Rooms and push

### HTTP-ROOM-01 (block): a connection joins a room, or sends to one, only after a check on what the room holds

**Why:** Each push to the room goes to all its members with no further check. A free room name lets any user read the news of
others, or write into a room that he was never let into.
**Find:** Look for `.join(`, `.to(` and `.toLocal(` in changed code. Follow the room name to its source, and look at the guard of
the handler.
**Break:**
- the payload holds the room name and the handler joins it;
- the name has the id of a record, and nothing checks the rights on that record. `Authenticated` alone is such a case when not
  every user may read the record;
- a handler pushes to a room named by the payload, such as "typing", and checks neither `conn.rooms.has(room)` nor the rights on
  the record;
- the join is in an `@OnEvent` handler: a refusal is not told to the client, and it waits for news that never comes;
- a room name without a type prefix, or one that starts with `principal:`, which belongs to the framework.
**Not a break:** a missing guard that `HTTP-SOCKETACCESS-02` of `socket-access.md` names for the whole handler: the lead joins the
two. A join after a sign-in check when every signed-in user may read the room, as in the recipe of the chat; a join in a connect
hook of a room made from `conn.principal`.
**Source:** `docs/http-socket/07-rooms-and-push.md`, "Best practices", "Patterns and antipatterns";
`docs/http-socket/11-access-change-push.md`, "Best practices";
`docs/http-socket/recipes/01-push-live-updates-to-a-room.md`, "Steps".

    @OnEvent('listen')                                                         // bad
    public async listen(@Payload() room: string, @Connection() conn: Conn) { conn.join(room); }

    @Command('open', { schema: IdSchema })                                     // good
    @SocketAccess('doc:read', { resource: fromPayload('id', 'doc') })
    public async open(@Payload() req: { id: string }, @Connection() conn: Conn) { conn.join(`doc:${req.id}`); }

### HTTP-ROOM-02 (block): a push holds only what every member of the room may read

**Why:** `fields: 'filter'` covers results and stream chunks, not pushes. A whole row in a push shows hidden fields to all
members.
**Find:** Read the payload of each `emit(`. Look at how the same record is answered by a command or an http route.
**Break:**
- a model or a row is pushed, and the read command or route of this record uses field rules, `@SocketAccess` with `fields`, or a
  transformer that removes fields;
- a push to a room with members of several tenants or roles holds data that only some may read.
**Not a break:** an id, a version or a reason, with the client reading the record again through a command.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Important behaviour";
`docs/http-socket/recipes/03-authorize-commands-with-permissions.md`, "Steps".

### HTTP-ROOM-03 (block): a push has the target that fits who sends it

**Why:** With several instances the wrong call gives each client the news several times, or not at all.
**Choices:**

| Option | Reaches | Fits |
| --- | --- | --- |
| `hub.to(room).emit` | All instances | One instance makes the change and tells all |
| `hub.toLocal(room).emit` | Connections of this instance | Each instance hears the same bus message and tells its own clients |
| `hub.toConnection(id).emit` | One connection, also on another instance with an adapter | A job that answers the connection that started it |
| `conn.emit` | This connection | Code that already has the connection |
| `hub.to(principalRoom(principalKey(p))).emit` | All devices of one signed-in user | News for one user |

**Find:** For each push find what calls it: a command, a service, a job, or a listener of a bus that all instances hear.
**Break:**
- `to(...)` in a listener of a cluster bus;
- `toLocal(...)`, `hub.connection(id)` or a loop over `hub.Connections` in a command, a service or a job that runs on one instance
  only, for clients that can be on any;
- `SocketServer.Io` used to emit, join or disconnect. It skips the check of names and sends to connections that are closing;
- a room that the code keeps in a `Map` of connections next to the hub.
**Not a break:** `hub.Connections.size` as the count of this instance; `toLocal` or a loop over `hub.Connections` in code that runs
on every instance, such as an `AccessPushTransport` or an override of `SocketServer.shutdown()`.
**Source:** `docs/http-socket/07-rooms-and-push.md`, "Services and extension points", "Important behaviour";
`docs/http-socket/17-several-instances.md`, "Patterns and antipatterns".

### HTTP-ROOM-04 (fix): the service that makes a change sends the push, with a prefixed name

**Why:** A push in a socket controller is missed when an http route or a job makes the same change. A name that the client uses
itself never reaches the listener.
**Find:** For each `emit(` in a socket controller, look for other callers of the service that makes the change. Read the event
names.
**Break:**
- the same change has an http route, a job or a command line entry, and only the socket handler pushes;
- an event named `state`, `auth_required`, `incompatible`, `refused`, `failed`, `acked` or `held`, or one with no feature prefix;
- a push before the change is saved.
**Not a break:** a push for something that exists only on sockets, such as "typing".
**Source:** `docs/http-socket/07-rooms-and-push.md`, "Important behaviour", "Best practices",
"Broadcast a saved comment from a domain service".

## Changes inside the package

For pull requests that change `errors.ts`, `stream.ts`, `hub.ts` or `connection.ts` of `packages/http-socket/src`.

### HTTP-STREAM-20 (block): a stream keeps its place until its source has settled, and always closes the source

**Why:** A client that opens and cancels streams could otherwise run any number of sources. A source that is not closed keeps its
cursor or listener.
**Find:** In `stream.ts` and `dispatcher.ts` follow each end of a stream: done, throw, cancel, stall, disconnect, shutdown, a
refused credit. Look at where the place is given back and where `return()` of the source is called.
**Break:**
- the place is given back when the `end` or `fail` frame is sent;
- a new way to end that does not abort the signal and does not call `return()`;
- a source step that runs outside the store of the call: `AuthzService.current()` is then empty in the generator.
**Source:** `docs/http-socket/06-stream-replies.md`, "Important behaviour".

### HTTP-ROOM-20 (block): a push checks its name and its rooms, and skips connections that are closing

**Why:** socket.io reads an empty list of rooms as "every socket". A connection whose principal was refused must get nothing more.
**Find:** For a new method of `SocketHub` or `SocketConnection` that sends, compare it with `push()` of the hub.
**Break:**
- it calls socket.io with no check of the name and of the room list;
- it does not leave out the connections that the principal guard is closing;
- it returns without an error when the server has not started or has shut down.
**Source:** `docs/http-socket/07-rooms-and-push.md`, "Important behaviour".

### HTTP-SOCKETERROR-20 (block): a new mapping sends only chosen fields

**Why:** `details` reaches the client in production. The mapping of `AccessDenied` leaves out the trace and the internals of the
rule for this reason.
**Find:** Read the `map` of each new or changed mapping in `errors.ts`, and the production path of `SocketErrorMapper`.
**Break:**
- `details` is made with a spread of the error, or has a stack, a query, a trace, a priority or a sort key;
- the message of an error without a mapping reaches the reply when `configuration.isProduction` is true;
- an `internal` reply without `errorId`, or with one that is not in the log line.
**Source:** `docs/http-socket/05-error-mapping.md`, "How it works"; `docs/http-socket-common/04-error-codes.md`,
"Important behaviour".

## Between subfiles

Report these to the lead, with the other file named:

- An exception thrown by code that http and sockets share needs an answer in both maps: `@HandleException` and
  `@HandleSocketException`, or a class that both already know. See `errors.md`.
- `InvalidOperation` is 500 on http and `failed_precondition` on a socket, and a class with its own http status, such as
  `LimitExceeded`, is `internal` on a socket. Shared code that throws them needs a look at both sides. See `errors.md`.
- A changed event name or payload also changes the contract and the client. See `socket-client.md`.
- A caller who loses a right stays in the rooms that it joined: `authz.changed` tells the client, and the server takes nobody out
  of a room. See `socket-access.md`.

## Features without a rule

- Wrong push names, `sys.` names and wrong room lists: `emit` and `to` throw.
- `conn.connectedAt`, `conn.protocol`, `conn.connected`: nothing to choose.
- Credit and backpressure: the client sends the credit, and the package handles it. The limits are in `socket-durable.md`.
- `SocketHub` subclass with methods for an application: free code; the rules for push apply to it.
