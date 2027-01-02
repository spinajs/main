---
area: http
paths:
  - 'packages/http-socket-common/src/**'
  - 'packages/http-socket-client/src/**'
  - 'packages/http-socket-example/src/**'
imports:
  - '@spinajs/http-socket-common'
  - '@spinajs/http-socket-client'
  - '@spinajs/http-socket-client/browser'
  - '@spinajs/http-socket-client/node'
  - 'socket.io-client'
symbols:
  - SocketClient
  - TypedSocketClient
  - connect_error
  - defineContract
  - WIRE_EVENTS
  - SYSTEM_EVENTS
  - PROTOCOL_VERSION
  - CommandRequest
  - isCommandRequest
  - isEventFrame
  - isSocketError
  - CommandPayload
  - CommandResult
  - EventPayload
  - ReconnectPolicy
  - OutboxStore
  - MemoryOutboxStore
  - IndexedDbOutboxStore
  - FileOutboxStore
---

# HTTP reviewer: socket protocol and socket client

Covers the frames that a socket server and its clients send to each other, typed contracts, and `SocketClient` with its outbox
stores. Handlers are in `socket-handlers.md`; pushes, streams of the server and own socket exceptions in `socket-replies.md`;
principals in `socket-access.md`; the server side of durable commands and limits in `socket-durable.md`.

## Read first

- `../_common.md`
- `packages/http-socket-common/CLAUDE.md`, when the pull request changes that package. `packages/http-socket-client` has no guide:
  the last section of this file stands in for it.
- an own peer, relay or test harness: `docs/http-socket-common/01-wire-protocol.md`, `docs/http-socket-common/03-frame-guards.md`
- a contract: `docs/http-socket-common/06-typed-contracts.md`, `docs/http-socket-client/07-typed-contracts.md`
- connecting and signing in: `docs/http-socket-client/01-connection-and-reconnect.md`
- a durable command: `docs/http-socket-client/04-durable-commands.md`, `docs/http-socket-client/05-outbox-stores.md`
- a stream: `docs/http-socket-client/06-streams.md`
- errors and retries: `docs/http-socket-client/08-errors-and-retries.md`

## Wire protocol

### HTTP-WIRE-01 (block): code that reads frames uses the constants and guards of `http-socket-common`

**Why:** A frame comes from a peer that can be older, newer or hostile. A cast lets a malformed frame throw inside a listener, and
a literal event name that is wrong is never reported: the code waits for a frame that does not come.
**Find:** Look for `emit(` and `on(` on a raw socket.io socket, and for casts to `CommandRequest`, `CommandReply`, `Chunk` or
`SocketError`. Most applications have none of this: they use `SocketClient` and socket controllers.
**Break:**
- A literal `'cmd'`, `'evt'` or `'sys.shutdown'` where `WIRE_EVENTS` or `SYSTEM_EVENTS` has the name.
- A frame is cast, or checked by hand, where a guard exists: `isCommandRequest`, `isEventFrame`, `isCancelFrame`,
  `isStreamCredit`, `isChunk`, `isStreamEnd`, `isStreamFail`, `isSocketError`.
- A malformed command that has an acknowledgement gets no answer. Answer with the code `invalid_argument`. A frame without one is
  ignored.
- A reply is read by `reply.result` alone. Switch on `reply.ok`, then look for `'stream' in reply`.
- A caught reply error is thrown as a plain object. Use `SocketException.fromWire(reply.error)`.
**Not a break:** a test that sends a broken frame on purpose.
**Source:** `docs/http-socket-common/01-wire-protocol.md`, "Best practices", "Patterns and antipatterns";
`docs/http-socket-common/03-frame-guards.md`, "Custom peers and relays", "Best practices".

    socket.on('cmd', (frame: CommandRequest, ack) => run(frame.name, ack));     // bad
    socket.on(WIRE_EVENTS.command, (frame: unknown, ack) => {                   // good
      if (!isCommandRequest(frame)) return ack({ ok: false, error: malformed });
      return run(frame.name, ack);
    });

### HTTP-WIRE-02 (block): a guard proves the shape, and the receiver checks the meaning

**Why:** The guards never look into `payload` or `data`. They also accept a `deadline` of 0, an `after` without a key and
`credits` without an upper limit. Code that trusts them buffers what a stranger asks for, or passes an unchecked object to a
service.
**Find:** Follow `payload`, `data`, `deadline`, `credits` and `after` from the guard to their first use. Look for event and room
names that are put together at run time.
**Break:**
- `frame.payload` goes to a service or a query after `isCommandRequest()` alone, without a schema.
- A relay or own peer uses `credits` or `deadline` without an upper and a lower bound.
- An event or room name with an id or user input in it is not checked with `isName()`.
**Not a break:** a handler of `@Command` with a `schema`, or under an enforced contract (`HTTP-WIRE-05`): the server validates
there.
**Source:** `docs/http-socket-common/03-frame-guards.md`, "Important behaviour", "Naming rules", "Build a room event name safely".

### HTTP-WIRE-03 (block): the client sends a credential in `token`, and leaves `protocol` and `clientId` alone

**Why:** `auth.token` is the field that the built-in source of the server reads as a credential. The client overwrites `protocol`
and `clientId`. Every other field is a claim of the caller.
**Find:** Look at what the `auth` callback of the client returns. What the server does with the fields is in
`HTTP-SOCKETAUTH-03`.
**Break:**
- A password or API key is sent in an own field. Use `token`.
- The client sends `protocol` or `clientId` from `auth()` to change them. The client sets both, and the own value is lost.
**Not a break:** an own field with a value to show or to choose by, such as an app version, a locale or the name of the tenant.
**Source:** `docs/http-socket-common/02-handshake.md`, "App fields: custom handshake data", "Important behaviour",
"Best practices".

### HTTP-WIRE-04 (fix): a contract is a small module of types that both sides import

**Why:** The browser imports the contract. When the module imports server code, the bundle contains it or does not build. Maps
declared as `interface` do not fit `ContractShape`.
**Find:** Open the module with `defineContract`. Read its imports, the three maps and the argument. Look for the same payload type
declared a second time in a handler or a client.
**Break:**
- The module imports a controller, a model, a service or a Node module by value.
- `commands`, `events` or `clientEvents` is an `interface`. Use a type literal. The contract around them may be either.
- A stream command has a result type other than `AsyncIterable<Item>`.
- Two contracts have the same id, or a contract in a package that ships no manifest part has no explicit id. Write
  `defineContract<C>('chat')`.
- A handler or client repeats a payload type. Use `CommandPayload`, `CommandResult`, `EventPayload` or `ClientEventPayload`.
**Not a break:** `import type`; indexing a contract by hand, `C['commands']['x'][0]`, in an application that does it everywhere.
**Lint covers:** the compiler refuses an `interface` map. `spinajs build` reports a contract that it cannot resolve (`SOCK004`),
and `spinajs doctor` two equal ids (`SOCK005`). Applications without these commands get no report.
**Source:** `docs/http-socket-common/06-typed-contracts.md`, "Contract: custom implementation", "Important behaviour",
"Best practices"; `docs/http-socket-common/07-contract-helper-types.md`, "Best practices".

### HTTP-WIRE-05 (block): handlers and pushes have the names and types of the contract

**Why:** A contract exists only for the compiler. The client calls a name that no handler has, or reads a field that the push does
not carry, and both sides compile.
**Find:** For each command and event of a contract, open its handler or its push. Compare `prefix.name` with the key in the
contract. A payload that nothing checks is in `HTTP-SOCKETARG-01`, the mode of the manifest in `HTTP-SOCKET-06`.
**Break:**
- The key in the contract is not the controller prefix, a dot and the command name.
- A push goes through `hub.to(room).emit()` with a literal event name and an untyped object, and the contract has that event.
  `emit()` is not typed: wrap it in one function that uses `EventPayload`.
**Source:** `docs/http-socket-common/06-typed-contracts.md`, "Server enforcement", "Important behaviour";
`docs/http-socket-common/recipes/01-share-a-typed-contract-between-server-and-client.md`, "Variations", "Pitfalls".

### HTTP-WIRE-06 (block): a client recognises an error by `code` and `details`

**Why:** The class of an exception does not cross the wire. `instanceof RoomClosed` is always false on the client, so the special
case never runs. A message is text for people and can change.
**Find:** Look at each `catch` around `command()`, `durable()` and `stream()`, and at `failed` listeners.
**Break:**
- `instanceof` with a server subclass of `SocketException`.
- A comparison of `err.message`.
- Two causes share a code and the client guesses between them. The server puts the reason in `details`, and the client checks the
  type of it before use.
**Not a break:** `instanceof SocketException`.
**Source:** `docs/http-socket-common/04-error-codes.md`, "Important behaviour", "Patterns and antipatterns".

    if (err instanceof RoomClosed) leave();                                            // bad: never true here
    if (err instanceof SocketException && err.code === 'failed_precondition') leave(); // good

## Socket client

### HTTP-SOCKETCLIENT-01 (block): a client is a `SocketClient`, and `io` only changes the transport

**Why:** A raw socket.io client has no protocol version, no deadline, no credits and no resend with a key. After a reconnect
socket.io sends the packets that it buffered offline, also when the application already tried again.
**Find:** Look for an import of `socket.io-client`, `io(` and `connect_error`. Read the `io` option of each `new SocketClient`.
**Break:**
- `io(url)` against a server of `@spinajs/http-socket`.
- `io` holds `reconnection`, `autoConnect`, `forceNew`, `retries` or `auth`. The client overwrites them, so the line has no
  effect. Use the options `reconnect`, `autoConnect` and `auth` of the client.
- A client is made per component, page or call, where one per application would do. Each one is a connection, and with the same
  outbox they work against each other.
**Not a break:** `io: { transports: ['websocket'] }`, headers, proxies; a raw client in a test of the protocol.
**Source:** `docs/http-socket-client/01-connection-and-reconnect.md`, "IoOptions: custom transport settings",
"Important behaviour".

### HTTP-SOCKETCLIENT-02 (block): `auth()` reads the current token on every connect

**Why:** The client calls `auth()` again for each reconnect. A token captured at the start is expired hours later, and the client
stops with `auth_required` although the user is signed in.
**Find:** Read the `auth` option and where its value comes from.
**Break:**
- The callback returns a constant, or a variable that is set once when the client is made.
- The token or another secret is part of `url`, `clientId` or `io.query`. These appear in logs and in the records of the server.
- The callback waits for the user, for example for a dialog. Each attempt then ends at `connectTimeoutMs` and starts again. Throw
  instead, and sign in on `auth_required`.
**Not a break:** a fixed service token of a worker that is read from configuration.
**Source:** `docs/http-socket-client/01-connection-and-reconnect.md`, "AuthProvider: custom implementation",
"Patterns and antipatterns".

    const token = session.token;
    new SocketClient({ url, auth: () => ({ token }) });                       // bad: the token of the start
    new SocketClient({ url, auth: async () => ({ token: await session.freshToken() }) });   // good

### HTTP-SOCKETCLIENT-03 (block): the application reacts to the three stops, and ends the client

**Why:** After `auth_required`, `incompatible` and `refused` the client stays offline until `connect()` is called. An application
that does not listen shows a page that looks alive and gets no more data.
**Find:** For each client, look for listeners of `auth_required`, `incompatible`, `refused` and `state`, and for the call that
ends the client at sign-out, unmount or shutdown.
**Break:**
- One of the three has no listener in an application that people use. For each: sign in and `connect()`; ask the user to reload or
  update; show the reason.
- `connect()` is called at once in `incompatible` or `refused`, or in a loop after `auth_required` without a new token.
- `close()` is used for a pause. It is final: `connect()` throws after it. Use `disconnect()`.
- Sign-out leaves the client connected, or only calls `disconnect()` and then uses the same client for another user.
- `close()` is not awaited before the outbox is opened again or the process ends.
**Not a break:** a short script or test that connects, sends one command and closes.
**Source:** `docs/http-socket-client/01-connection-and-reconnect.md`, "Control methods", "Best practices";
`docs/http-socket-client/recipes/01-connect-with-a-token-and-recover-from-stops.md`, "Steps", "Pitfalls".

### HTTP-SOCKETCLIENT-04 (block): each call uses the method that fits what may be lost

**Why:** A plain command is sent at most once, and an event sent offline is dropped without an error. A payment sent in this way
is lost in a tunnel, and nobody is told.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `command()` | reads; a write whose failure the user sees and repeats | a write that must survive a drop or a reload |
| `command()` with `whenOffline: 'wait'` | the first call after the start; a read that may wait until `timeoutMs` | a write that must survive a reload: the wait is in memory |
| `durable()` with an outbox | orders, edits, payments; work made offline | reads, streams, a command that is not `idempotent` on the server |
| `emit()` | cursors, typing, positions: the next value replaces a lost one | anything that somebody misses when it is lost |
| `stream()` | large or open-ended results | one small result |

**Find:** For each call, name what the user loses when the connection drops now.
**Break:**
- A write that must not be lost goes through `command()` or `emit()` with no way to see or repeat it.
- An `emit()` result `false` matters to the caller and is ignored.
- `durable()` carries a read, or a value where only the newest one counts.
- `whenOffline: 'wait'` on a call in a user interface without a visible waiting state and a `timeoutMs` that fits it.
**Source:** `docs/http-socket-client/02-commands.md`, "Important behaviour", "Best practices";
`docs/http-socket-client/03-events.md`, "Important behaviour"; `docs/http-socket-client/04-durable-commands.md`.

### HTTP-SOCKETCLIENT-05 (block): a retry follows `retryable`, and does not repeat a write

**Why:** After `unavailable` or `deadline_exceeded` the command may have run. Both are `retryable`, so a loop that repeats an
order creates two orders.
**Find:** Look for loops, timers and `catch` blocks that call `command()` or `stream()` again.
**Break:**
- A write through `command()` is repeated. Use `durable()`, or a command that gives the same result when it runs twice.
- The loop decides by a list of codes. Use `err.retryable`.
- The loop ignores `err.retryAfterMs`, has no growing wait or has no end. Use `ReconnectPolicy.delay(attempt, err.retryAfterMs)`
  and a maximum number of attempts.
- Own code reconnects by a timer. The client does this.
**Not a break:** a repeated read.
**Source:** `docs/http-socket-client/08-errors-and-retries.md`, "ReconnectPolicy: reuse for your own retries",
"Patterns and antipatterns"; `docs/http-socket-common/04-error-codes.md`, "Best practices".

### HTTP-SOCKETCLIENT-06 (block): a durable command is idempotent on the server, and its end is handled

**Why:** The server refuses a key on a command that is not `idempotent`, and the entry goes to the failed list, where it stays.
The promise rejects on a refusal and on `close()`; without a `catch` that ends a Node process.
**Find:** For each `durable()` name, open the `@Command` with that name. Then look at the promise, at the listeners `acked`,
`failed` and `held`, and at the reader of `store.failed()`.
**Break:**
- The server command has no `idempotent: true`. `ordered: 'client'` is a choice: see `HTTP-DURABLE-01`.
- The promise has neither a `catch` nor an `await` whose error is handled. `.catch(() => undefined)` is right beside a `failed`
  listener.
- Only the promise tells the user the result. After a reload the entry has no caller: listen to `acked` and `failed`.
- No listener for `held`. Nothing is sent until the user signs in, and then `disconnect()` and `connect()` are called.
- Nobody reads `store.failed()` or calls `clearFailed()`: refused work is lost for the user and the list grows.
- `key` starts with the `clientId` and a colon: `durable()` rejects it. Or it is a counter that starts again after a reload: the
  server refuses a used key that comes with another payload. Use the id of the operation, such as a UUID.
- A new `key` is made for the second try of the same operation. The key belongs to the operation, not to the call.
- `durable.maxPayloadBytes` is larger than the limit of the server.
**Source:** `docs/http-socket-client/04-durable-commands.md`, "Server requirements", "Important behaviour", "Best practices";
`docs/http-socket/12-durable-commands.md`, "Decorators", "Important behaviour".

    client.durable('orders.place', order);                                             // bad
    client.durable('orders.place', order, { key: order.id }).catch(() => undefined);   // good
    client.on('failed', ({ entry, error }) => showRejected(entry, error));

### HTTP-SOCKETCLIENT-07 (block): `clientId` is stable for an installation and is no secret

**Why:** The server scopes idempotency keys and ordered queues by `clientId`. With a new one after a reload, a command that
already ran runs again.
**Find:** Read the `clientId` option and where the value is stored.
**Break:**
- With an outbox that survives a restart, `clientId` is a new random value on each start, for example `crypto.randomUUID()` in the
  constructor call.
- `clientId` holds an email, a token or a session id.
- Two users of one browser share an outbox. Name the outbox and its `clientId` for each user.
**Not a break:** no `clientId` on a client without an `outbox` option: the client makes one.
**Source:** `docs/http-socket-client/01-connection-and-reconnect.md`, "Configuration", "Best practices";
`docs/http-socket-client/05-outbox-stores.md`, "Switch the signed-in user in a browser tab".

### HTTP-SOCKETCLIENT-08 (block): the outbox store fits the place where the client runs

**Why:** The default store is in memory. An application that says "saved, will be sent later" then loses the work on a reload.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `MemoryOutboxStore` (default) | tests; work that may be lost with the page or process | offline work that the user believes to be saved |
| `IndexedDbOutboxStore` of `/browser` | a browser; binary payloads; one live tab per name | several tabs on one name: the second one is refused |
| `FileOutboxStore` of `/node` | a Node worker; up to some thousands of entries; payloads that are plain JSON | binary data, dates, maps; two processes on one file; a folder that is lost with the container |
| own `OutboxStore` | a medium that the application already has, such as SQLite in a desktop application | a wish to observe entries: wrap a shipped store |

**Find:** Read the `outbox` option, the path or name, and how many clients can open it at the same time.
**Break:**
- Durable commands that must survive a reload, with no `outbox`.
- Two processes, replicas or tabs open the same store.
- `exclusive: false` on `IndexedDbOutboxStore` with the real IndexedDB, to silence the error about a second tab.
- The path of `FileOutboxStore` is in a temporary folder or in a container without a volume.
- The next client or store on the same outbox opens before `await client.close()` and, for IndexedDB, `await store.close()`.
**Source:** `docs/http-socket-client/05-outbox-stores.md`, "Shipped stores", "Important behaviour", "Best practices".

### HTTP-SOCKETCLIENT-09 (block): an own `OutboxStore` keeps the whole contract

**Why:** The queue sends a command when `add()` resolves, and tells the caller the result when `remove()` or `fail()` resolves. A
store that resolves earlier loses or repeats commands after a crash.
**Find:** Go through the six methods `add`, `pending`, `remove`, `fail`, `failed` and `clearFailed` with the table of the
contract.
**Break:**
- `seq` is made from the length of the list, `Date.now()` or the largest entry that is left. It must be a stored counter that is
  never used twice, also after the newest entry was removed.
- A method resolves before the change is durable, or a write error is swallowed.
- `pending()` or `failed()` does not return entries by ascending `seq`.
- `fail()` removes and adds in two steps that a crash can separate, or adds an entry whose `seq` is not pending.
- The store returns or keeps the object of the caller. Copy payloads in both directions.
- A wrapper forwards only the methods it observes.
- The key is not stored, or an absent `key` is stored as `null`.
**Source:** `docs/http-socket-client/05-outbox-stores.md`, "The `OutboxStore` contract", "OutboxStore: custom implementation",
"OutboxStore: extend a shipped store".

    const seq = this.entries.length + 1;     // bad: used again after remove()
    const seq = ++this.state.lastSeq;        // good: stored together with the entry

### HTTP-SOCKETCLIENT-10 (block): a stream is read to its end, cancelled or resumed by the application

**Why:** The client does not resume a stream after a drop. An iterator that is left without `return()` keeps the handler on the
server open until its stall timeout, 60 seconds by default.
**Find:** For each `stream()`, follow the iterator: the loop, `break`, the `signal`, the `catch`, and `credits`.
**Break:**
- A long stream restarts from the beginning after a drop, or stops for good. Put the position in the payload and start again from
  the last item that was handled, when the error is `retryable`.
- `next()` is called by hand, and the iterator is then dropped without `return()` or an aborted `signal`.
- A component unmounts while the stream runs, and nothing aborts it.
- `credits` above `http.socket.streams.maxCredits` of the server, or a high value for large chunks: that many wait in memory.
- `stream()` on a command that gives one result, or `command()` on a stream. Both end with `failed_precondition`.
**Not a break:** `break` inside `for await`; it cancels the stream.
**Source:** `docs/http-socket-client/06-streams.md`, "Important behaviour", "Best practices",
"Download a snapshot and resume after a drop".

### HTTP-SOCKETCLIENT-11 (fix): listeners are removed, and an error in one is seen

**Why:** A listener of a closed page still runs, and a second one is added at each visit: one message then appears twice, three
times. A listener that throws goes to `onListenerError`; its default throws the error again outside the caller, which can end a
Node process.
**Find:** For each `client.on()`, look for the returned function and its call. Read the names of server events.
**Break:**
- The result of `on()` is dropped in a component, a hook or an object that lives shorter than the client.
- A Node service has no `onListenerError`, and its listeners do work that can throw.
- An `async` listener without its own `catch`.
- `onListenerError` is empty: the error is then lost.
- A server event has the name of a lifecycle event: `state`, `auth_required`, `incompatible`, `refused`, `acked`, `failed` or
  `held`. The client never delivers it.
- The listener is added after the command that causes the first event.
**Source:** `docs/http-socket-client/03-events.md`, "onListenerError: custom implementation", "Important behaviour",
"Best practices".

    useEffect(() => { client.on('chat.message', show); }, [room]);           // bad
    useEffect(() => client.on('chat.message', show), [room]);                // good: on() returns the remover

### HTTP-SOCKETCLIENT-12 (fix): with a contract, calls go through `typed()`, and binary data is read in one way

**Why:** An untyped call with a renamed command compiles and fails at run time. Binary data is an `ArrayBuffer` in a browser and a
`Buffer` in Node, so code tested in Node fails in the browser.
**Find:** Look for `client.command<`, `client.on(` beside an existing contract, and for uses of a binary result or event field.
**Break:**
- `client.command<Result>('name', ...)` where the contract has the command. Use `client.typed(contract)`.
- A cast of a payload to make a typed call compile. Change the contract.
- `typed()` is treated as a check of what the server sends. It changes types only.
- `Buffer` methods on a received value in code that also runs in a browser. Use `new Uint8Array(result)`.
- Typed arrays or dates in the payload of `FileOutboxStore`: see `HTTP-SOCKETCLIENT-08`.
**Source:** `docs/http-socket-client/07-typed-contracts.md`, "Important behaviour", "TypedSocketClient: wrap it in a domain API";
`docs/http-socket-client/02-commands.md`, "Binary payloads".

## Changes inside the packages

### HTTP-WIRE-20 (block): a change of the protocol works with a peer that does not have it

**Why:** Servers and browsers of different releases talk to each other. A tab that is open since yesterday runs the old client.
**Find:** Compare the frame types, `ERROR_CODES`, `PROTOCOL_VERSION` and the guards with the base branch. For each change ask
twice: new client with old server, old client with new server.
**Break:**
- A new field of a frame or handshake is required by its type or by a guard.
- A field gets another meaning, or is removed while an old peer still sends or reads it.
- A new `ErrorCode`. An old client does not know it and reports `internal`. Put the difference in `details`.
- A new frame that one side waits for, without a way to see that the peer knows it.
- `PROTOCOL_VERSION` is raised for a change that an optional field can carry. It refuses every old client. It is not raised for a
  change that breaks old ones.
**Source:** `packages/http-socket-common/CLAUDE.md`, "Invariants"; `docs/http-socket-common/01-wire-protocol.md`,
"Important behaviour".

### HTTP-WIRE-21 (block): `http-socket-common` stays free of dependencies, and its guards stay strict

**Why:** The package is part of browser bundles. Its guards are the first thing that reads text from a stranger, and ids and names
that pass them go into log lines and metric labels.
**Find:** Read `package.json`, the imports, and each changed guard or pattern.
**Break:**
- A runtime dependency, a Node module, or a Node global such as `Buffer` or `process`.
- A guard that throws, for example on a getter, a cycle or `null`.
- `ID_PATTERN` or `NAME_PATTERN` accepts more characters, or a length limit is gone.
- A guard refuses a frame for its meaning, such as `after` without a key. The server answers that with an error the client can
  read.
- `toWire()` sends `cause`, a stack or the text of an unknown error.
**Source:** `packages/http-socket-common/CLAUDE.md`, "Invariants".

### HTTP-WIRE-22 (block): a change of a shared name reaches every package that repeats it

**Why:** Some packages repeat names as text, so the compiler does not see that they are out of date.
**Find:** For a changed export, wire event or contract type, open the places below.
**Break:**
- A new export has a name that `http-socket` or `http-socket-client` already exports. Both export everything of this package
  again.
- `WIRE_EVENTS` for streams changed, and `STREAM_FRAMES` in `packages/asyncapi/src/build.ts` did not.
- `defineContract` is renamed or moved. The compiler finds contracts by this name and package, and `packages/client` prints the
  import into generated code.
- The protocol or a used option changed, and `packages/http-socket-example` still shows the old use.
**Source:** `packages/http-socket-common/CLAUDE.md`, "Where a change reaches further".

### HTTP-SOCKETCLIENT-20 (block): the main entry of the client runs in a browser, and internals stay internal

**Why:** A Node import in the main entry breaks the build of every browser application. An exported internal class becomes an API
that applications extend.
**Find:** Look at the imports of changed files, `package.json` and the entry files `index`, `browser` and `node/index`.
**Break:**
- A file outside `src/node/` imports a Node module, uses a Node global, or imports from `src/node/`.
- A store for one platform is exported from the main entry.
- A new runtime dependency.
- `Connection`, `CommandDispatcher`, `DurableQueue`, `StreamDispatcher`, `ClientStream` or `Emitter` is exported.
- A changed default of an option without a changeset and an update of the docs page that lists it.
**Lint covers:** no lint rule. `test/isomorphic.test.ts` and `test/index.test.ts` of the package fail on most of these. Report a
pull request that relaxes these tests.
**Source:** `packages/http-socket-client/test/isomorphic.test.ts`; `docs/http-socket-client/README.md`, "Extension points".

### HTTP-SOCKETCLIENT-21 (block): only the durable queue sends again, and it stores before it sends or reports

**Why:** These rules together give "runs once, in order". When one is gone, a command runs twice or the user is told about a
result that a reload undoes.
**Find:** Read the changed path in `connection`, `commands`, `durable` and `streams` from the call to the settled promise. Play a
drop after each step.
**Break:**
- A class other than `Connection` holds or creates the socket.io socket, or `reconnection` and `retries` of socket.io are turned
  on.
- The send buffer of socket.io is not emptied on a disconnect. Old plain commands then go out again.
- A plain command or a stream is sent a second time.
- A durable entry is sent before `add()` resolved, or a caller is told before `remove()` or `fail()` resolved.
- Callers hear results in the order of replies, not in the order of sending.
- A request goes out without the `after` of the entry before it.
- A timer or a listener on an `AbortSignal` is left after a call settled.
**Source:** `docs/http-socket-client/04-durable-commands.md`, "How it works", "Important behaviour";
`docs/http-socket-client/01-connection-and-reconnect.md`, "Important behaviour".

### HTTP-SOCKETCLIENT-22 (block): stored outboxes and event names of applications keep working

**Why:** An outbox holds work of users that was not sent yet. A release that cannot read it loses this work.
**Find:** Look at the file format of `FileOutboxStore`, the database version of `IndexedDbOutboxStore`, `OutboxEntry`, the
`OutboxStore` interface and the list of lifecycle events.
**Break:**
- A changed format, key path or database name without code that reads the old one. A raised database version also needs an answer
  to another tab that still holds the old one.
- A new required method or field of `OutboxStore`: own stores of applications do not have it.
- A new lifecycle event is missing in `LIFECYCLE_EVENTS`, or has a name that applications use for a server event. It hides that
  event.
- A store method that is not covered by the test suite that all shipped stores share.
**Source:** `docs/http-socket-client/05-outbox-stores.md`, "Schema", "The `OutboxStore` contract";
`docs/http-socket-client/03-events.md`, "Lifecycle events".

## Features without a rule

- `docs/http-socket-example`: a sample application with fixed demo tokens and a store in memory. Check only `HTTP-WIRE-22`.
- Own socket exceptions (`docs/http-socket-common/05-custom-socket-exceptions.md`): in `socket-replies.md`.
- Ranges of timeouts, credits, window and payload size: the constructor and the calls throw a `RangeError`.
- Trace context: the client sends the active OpenTelemetry span by itself, and the guards check the field.
- The notices `sys.shutdown` and `sys.disconnect`: the client waits, reconnects or stops by itself. Showing them is a choice of
  the application.
