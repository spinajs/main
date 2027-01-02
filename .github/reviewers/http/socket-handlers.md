---
area: http
paths:
  - 'packages/http-socket/src/controller.ts'
  - 'packages/http-socket/src/decorators.ts'
  - 'packages/http-socket/src/registry.ts'
  - 'packages/http-socket/src/contract.ts'
  - 'packages/http-socket/src/args.ts'
  - 'packages/http-socket/src/interfaces.ts'
  - 'packages/http-socket/src/dispatcher.ts'
  - 'packages/http-socket/src/context.ts'
  - 'packages/http-socket/src/stages/**'
  - 'packages/http-socket/src/index.ts'
  - 'packages/http-socket-example/src/**'
imports:
  - '@spinajs/http-socket'
  - 'socket.io'
  - 'ws'
symbols:
  - BaseSocketController
  - SocketController
  - OnEvent
  - SocketArg
  - PayloadArg
  - SocketMiddleware
  - UseSocketMiddleware
  - STAGE_ORDER
  - SizeStage
  - RateStage
  - InFlightStage
  - ReadyStage
  - AuthenticationStage
  - LookupStage
  - IdempotencyStage
  - OrderingStage
  - PoliciesStage
  - AccessFieldsStage
  - ArgumentsStage
  - SocketDispatcher
  - SocketServer
  - Server
  - WebSocketServer
---

# HTTP reviewer: socket handlers

Covers socket controllers, handler arguments, the command pipeline and its middlewares. Errors, stream replies, rooms and push are
in `socket-replies.md`; who may connect, policies and `@SocketAccess` in `socket-access.md`; durable commands, limits, shutdown
and several instances in `socket-durable.md`; the wire protocol and the client in `socket-client.md`.

`@Payload` runs the input filters and hydrators of `@spinajs/http`, and socket policies extend its `BasePolicy`. So a change of
those classes in `packages/http` can also be a change for sockets.

## Read first

- `../_common.md`
- Controllers, hooks, contracts: `docs/http-socket/02-controllers.md`. Arguments: `docs/http-socket/03-handler-arguments.md`.
- A middleware or a stage: `docs/http-socket/04-command-pipeline.md`
- A whole controller: `docs/http-socket/recipes/01-push-live-updates-to-a-room.md`

The start of the server already refuses a duplicate or wrong handler name, two kinds of handler on one method, and decorators on a
method that is no handler. Do not look for these.

## Controllers

### HTTP-SOCKET-01 (block): each message uses the kind of handler that gives what its sender needs

**Why:** A refused or failed event is written to the log and dropped. The client never learns that its change was lost.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `@Command` | The client needs the result or the error; the message changes data | Many small signals that nobody waits for |
| `@OnEvent` | A signal that may be lost: typing, cursor position, presence | Saved data, work the user must see fail, a retry or an order |
| `@Command` that returns an async iterable | More data than one reply should carry, or a feed for one caller | A result that must be stored for a retry |
| Push with `SocketHub` | The server starts; many clients get the same news | The answer to one request |
| `@OnConnect`, `@OnDisconnect` | Set up and clean up the state of a connection | A check that decides who may connect or act |
| An http route | Uploads, large files, callers with no socket | News from the server |

**Find:** List every new or changed `@OnEvent` and hook. Read what the method does, and what happens when it throws.
**Break:**
- an `@OnEvent` handler that writes a business record, or throws an error that is written for the user;
- a package that opens its own `socket.io` or `ws` server for messages of the application: it has no handshake check, limits,
  policies or shutdown;
- a check in an `@OnConnect` hook that throws to refuse the connection. The error is only a warning in the log, and the connection
  stays open. Refuse in a `SocketPrincipalSource` or a `SocketConnectionContext`.
**Not a break:** an event that updates `conn.data` or sends a push which the next event replaces.
**Source:** root `CLAUDE.md`, "Use what the framework has"; `docs/http-socket/02-controllers.md`, "Important behaviour";
`docs/http-socket/07-rooms-and-push.md`, "How it works".

### HTTP-SOCKET-02 (block): state of one connection is in `conn.data`

**Why:** One controller object serves all connections. A field shows the data of one user to another one.
**Find:** List the fields of each changed class that extends `BaseSocketController`, and the fields of the services it uses for
state of a user. Look for writes outside `resolve()`.
**Break:**
- a handler or hook assigns a field, or changes an array, `Map` or `Set` in a field, with data that belongs to one caller or one
  connection;
- a `Map` in a field that is keyed by `conn.id`. A recovered connection uses the same id, and the disconnect hook of the dropped
  one can still run and delete the new entry.
**Not a break:** a field with an injected service or a constant; a `WeakMap` in a field that is keyed by the connection object; a
store in memory of a sample, whose records every caller of the command may read.
**Source:** `docs/http-socket/02-controllers.md`, "Important behaviour", "Best practices", "Patterns and antipatterns".

    protected items: string[] = [];                                            // bad
    public async add(@Payload() item: Item) { this.items.push(item.name); }

    public async add(@Payload() item: Item, @Connection() conn: Conn) {        // good
      (conn.data.items ??= []).push(item.name);
    }

### HTTP-SOCKET-03 (block): a hook is safe to run again and does not need a policy

**Why:** Hooks run no policies, and a connect hook runs again for each connection that is recovered after a short drop. Counters
then grow, and a room is joined by a caller who was never checked.
**Find:** Open each `@OnConnect` and `@OnDisconnect` method. Look for counters, inserts, `join`, and for `conn.rooms`.
**Break:**
- a connect hook that reads or changes protected data, or joins a room of a resource, with no check in its own code;
- a counter, an insert or a push "joined" in a connect hook that does not read `conn.recovered`, when a second run gives a wrong
  result;
- `conn.rooms` read in an `@OnDisconnect` hook. It is empty there; keep the names in `conn.data`.
**Not a break:** `conn.join` with the same room a second time; a join that uses only `conn.principal`, such as a room of the user.
**Source:** `docs/http-socket/02-controllers.md`, "Important behaviour", "Best practices";
`docs/http-socket/recipes/01-push-live-updates-to-a-room.md`, "Pitfalls"; `docs/http-socket/14-shutdown-and-recovery.md`,
"Best practices".

### HTTP-SOCKET-04 (block): a socket controller is loaded before `SocketServer` resolves, from a folder of its own

**Why:** The list of handlers is built once. A controller that is loaded later has no route, and no error says so.
**Find:** For a new controller, find how it is loaded: `system.dirs.socketControllers` or an import. Then find where
`DI.resolve(SocketServer)` runs.
**Break:**
- the import of the controller runs after `SocketServer` was resolved, or nothing loads the file;
- the file is in a folder of `system.dirs.controllers`, which the http loader scans;
- `@SocketController()` with no prefix in a package: its names can collide with names of the application, and then the start
  fails.
**Source:** `docs/http-socket/01-socket-server.md`, "Important behaviour", "Patterns and antipatterns";
`docs/http-socket/02-controllers.md`, "Best practices".

### HTTP-SOCKET-05 (block): a subclass that declares a handler again repeats its name and its options

**Why:** The new decorator replaces the name and all options of the base handler. The policies stay, but the schema, the timeout
and the retry protection are gone, or the client calls a name that is not served any more.
**Find:** Look for a class that extends another socket controller and has `@Command` or `@OnEvent` on a method that the base class
also has. Compare the arguments of both decorators.
**Break:**
- `@Command()` or `@OnEvent()` with no name over a base handler that has another name than its method;
- a base handler with `schema`, `idempotent`, `ordered` or `timeoutMs`, and a new decorator without them;
- a subclass that wants to open a base handler, and adds a policy to its class only. The guards of the base handler stay, and both
  must pass;
- a subclass that wants to restrict, and adds a second `@SocketPolicy` where the base class or the base handler already has one.
  Guards at one place are alternatives, so the base guard alone still lets the caller in.
**Not a break:** a method override with no decorator: it keeps the whole base declaration.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Important behaviour"; `docs/http-socket/02-controllers.md`,
"Important behaviour".

### HTTP-SOCKET-06 (block): a contract protects the server only with the manifest mode `require`

**Why:** With the mode `off` the `contract` option does nothing. With `prefer` a contract that cannot be checked is skipped with a
warning, so wrong payloads reach the handler.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `contract` with the manifest mode `require` | The application builds a manifest; the check guards a boundary | A package without a manifest build |
| `contract` with the mode `prefer` | Moving to contracts step by step | A payload that reaches money, rights or a query |
| `schema` on each `@Command` | No manifest, or a limit that the type cannot say | Many commands whose types are complete |

**Find:** Look for `@SocketController(prefix, { contract })` and for commands of that controller without a `schema`. Then read
`system.manifest.mode` of the application, when the pull request has it.
**Break:**
- a command that depends on the contract for its limits (length, range, allowed values) in an application whose mode is not
  `require`, or in a package that says nothing about the mode;
- a contract rule that needs `regexp`, `uniqueItemProperties` or `$merge`. The contract cannot be compiled then. Put the rule in a
  `@Schema` of the payload class;
- `$data` used as a limit. The client sends the other value too, so it chooses a pair that passes.
**Not a break:** a contract used only for the types of the client, when each command has its own schema.
**Source:** `docs/http-socket/02-controllers.md`, "Server-enforced contracts".

## Handler arguments

### HTTP-SOCKETARG-01 (block): every payload has one schema that limits it

**Why:** With no schema nothing is checked: `null`, a wrong type or a text of a megabyte reaches the handler.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| `schema` in `@Command` or `@OnEvent` | The shape belongs to this one handler | A shape that http routes use too |
| A DTO class with `@Schema` and `@Payload() x: Dto` | The same payload on http and sockets; hydration into a class | |
| `@Payload(schema)` | A parameter with no class, when the handler has no `schema` | Together with another schema: it is not added |
| A contract | The client is generated from it, and the mode is `require` | A limit in an application without a manifest |

**Find:** For each handler with `@Payload`, look for the sources in this order: `schema` of the handler, `@Payload(schema)`,
`@Schema` of the class. Only the first one is used. Then read its `required`, `additionalProperties`, lengths and ranges.
**Break:**
- no source gives a schema;
- two sources, and only the unused one has the limit;
- text or a list with no maximum, or an object with open properties that is written to the database;
- `@Payload() id: string` or another single value where a grant limits fields. Input filters skip a single value, so use an
  object.
**Not a break:** no schema for a binary payload that the handler checks by type and size; a schema from the manifest when the
application runs in mode `require`.
**Source:** `docs/http-socket/03-handler-arguments.md`, "Important behaviour", "Best practices";
`docs/http-socket/recipes/01-push-live-updates-to-a-room.md`, "Steps".

    @Command('rename')                                                         // bad: nothing is checked
    public async rename(@Payload() req: { id: string; name: string }) {}

    @Command('rename', { schema: RenameSchema })                               // good
    public async rename(@Payload() req: { id: string; name: string }) {}

### HTTP-SOCKETARG-02 (block): a handler gets its values from parameter decorators

**Why:** A parameter with no decorator is `undefined`. A value taken from the payload instead of the connection is chosen by the
client.
**Choices:**

| Need | Use |
| --- | --- |
| The body | `@Payload()` |
| The caller | `@Connection()` with `conn.principal` or `conn.user`, or `AuthzService.current()` in a service |
| Stop of the call | `@Signal()` |
| Why the connection ended | `@Reason()` in `@OnDisconnect` |
| A service for this call | `@FromDI()`; a service for the whole controller is a field with `@Autoinject()` |
| A value several handlers compute | Your own decorator: a `SocketArg` class and `SocketParameter(Type)` |
| A value fixed at connect | A key of a `SocketConnectionContext` |

**Find:** Read the parameter list of each changed handler. Then look for the same lines at the start of several handlers.
**Break:**
- a parameter with no decorator;
- a user id, tenant or role read from the payload or from `conn.handshake.auth`, and used as the identity of the caller;
- `@FromDI()` on a parameter whose type is an interface or a type literal: it never finds the service;
- two or more handlers that start with the same lookup of the same value.
**Not a break:** the id of another user in the payload, as the target of the action, with a check on it.
**Source:** `docs/http-socket/03-handler-arguments.md`, "Decorators", "Important behaviour", "Best practices";
`docs/http-socket/18-connection-context.md`, "Patterns and antipatterns".

### HTTP-SOCKETARG-03 (fix): an own argument or hydrator is cheap and changes nothing

**Why:** Extractors run one after another on each call, also for a call that then fails. A slow one delays every command, and a
write in it stays when the handler never runs.
**Find:** Open each class that extends `SocketArg`, `PayloadArg` or `ArgHydrator`. Look at the calls in `extract`, `hydrate` and
the `filter` override.
**Break:**
- a write, a push or a counter in an extractor;
- a remote call for a value that is the same during the whole connection;
- a subclass of `PayloadArg` whose `filter` does not call `super.filter`: the field limits of the grants are gone.
**Not a break:** one read by primary key of the record that the handler uses.
**Source:** `docs/http-socket/03-handler-arguments.md`, "Best practices", "`PayloadArg`: change how every payload is prepared".

## Pipeline and middlewares

### HTTP-SOCKETMW-01 (block): work around commands uses the part of the pipeline that is made for it

**Why:** A check in the wrong place does not run for events, or runs before the caller is known. Code repeated in handlers is
missed in the next one.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| A policy, `@SocketAccess` | May this caller do this | Changing the result |
| `SocketArg` | A value for the handler | Work after the handler |
| `onBefore` of a `SocketMiddleware` | Refusing for a reason that is not about rights, preparing state | An answer, when you only want to prepare |
| `onAfter` | Changing the result of a command | Logging and counters: `onFinish` sees the final reply |
| `onFinish` | Logs, counters, clean up after each command | Changing the reply |
| `onAround` | A scope that must stay open around the rest, such as an `AsyncLocalStorage` | Work that the other hooks can do |
| `SocketDispatcher` subclass with `callStorage` | One more field in the store of every call, also events and hooks | One command |

**Find:** List new classes that extend `SocketMiddleware`, and lines that several handlers repeat first or last.
**Break:**
- a middleware that only asks for a role or a permission;
- a limit, log or check that must also cover events or hooks, written as a middleware. Middlewares run for commands only;
- `onAround` that only measures, logs or checks.
**Source:** `docs/http-socket/04-command-pipeline.md`, "Hooks", "Around middlewares", "Important behaviour", "Best practices".

### HTTP-SOCKETMW-02 (block): a middleware is registered in the way its scope needs

**Why:** A middleware that is registered in the wrong way does not run, or all commands share the options of the first one. No
error says so.
**Choices:**

| Scope | Registration |
| --- | --- |
| All commands | `@Injectable(SocketMiddleware)`, a singleton, loaded before `SocketServer` resolves |
| Some commands by a rule | The same, with `isEnabled(handler)` |
| One controller or command | `@UseSocketMiddleware(Type)` |
| One controller or command, with options | `@UseSocketMiddleware(Type, ...options)` and `@NewInstance()` on the class |

**Find:** For each middleware class read its decorators, its constructor and every place that mounts it.
**Break:**
- `@NewInstance()` on a class that should run for all commands: the global list leaves it out;
- options in `@UseSocketMiddleware` and no `@NewInstance()` on the class;
- a test of `ctx.request.name` at the start of each hook, where `isEnabled(handler)` can decide once.
**Source:** `docs/http-socket/04-command-pipeline.md`, "Decorators", "Services and extension points", "Important behaviour",
"Best practices".

### HTTP-SOCKETMW-03 (block): `Order` is an offset from `STAGE_ORDER` and fits what the middleware reads

**Why:** A refusal after the idempotency stage claims the key first. A middleware before the lookup stage has no handler, and
before the arguments stage it has no arguments.
**Find:** Read `Order` and then which fields of `ctx` the hooks use. Compare with the stages: Size 100, Rate 200, InFlight 300,
Ready 320, Authentication 350, Lookup 400, Idempotency 500, Ordering 550, Policies 600 (the field filter runs at 650),
Arguments 700.
**Break:**
- a plain number in `Order`;
- `onBefore` reads `ctx.handler` with an order under `STAGE_ORDER.Lookup`, or `ctx.args` under `STAGE_ORDER.Arguments`, with no
  test for `undefined`;
- a refusal that does not depend on rights or earlier commands, placed after `STAGE_ORDER.Idempotency`;
- work that reads what the previous ordered command wrote, placed before `STAGE_ORDER.Ordering`;
- a remote call or a database read before `STAGE_ORDER.Rate`.
**Source:** `docs/http-socket/04-command-pipeline.md`, "How it works", "Best practices".

    public readonly Order = 420;                                               // bad
    public readonly Order = STAGE_ORDER.Lookup + 20;                           // good

### HTTP-SOCKETMW-04 (block): a hook changes the reply only on purpose

**Why:** A value returned from `onBefore` is the answer: the policies and the handler do not run. An `onAround` that catches hides
the error, and the client reads success.
**Find:** Read the return paths of `onBefore`, the use of `ctx.error` in `onAfter`, and every `catch` in `onAround`.
**Break:**
- `onBefore` whose last line returns the value of a helper, such as `return this.Counter.inc()` or `return this.Map.set(...)`;
- `onBefore` that answers before `STAGE_ORDER.Policies` with data that needs rights;
- `onAfter` that uses `ctx.result` and does not first leave when `ctx.error !== undefined`;
- `onAround` that catches and does not throw again, does not return the value of `proceed()`, or calls `proceed()` twice;
- `onAfter` that replaces a stream result with an async generator. When the client leaves early the source is never closed. Use an
  iterator object that passes `next`, `return` and `throw` on.
**Not a break:** a cache or a maintenance answer that returns a value from `onBefore` after the policies or with public data.
**Source:** `docs/http-socket/04-command-pipeline.md`, "Answering in `onBefore`", "`onAfter` and errors",
"Patterns and antipatterns"; `docs/http-socket/06-stream-replies.md`, "Wrap every chunk of a stream".

### HTTP-SOCKETMW-05 (block): data of one command is not in a field of a shared middleware

**Why:** One global middleware serves all commands at the same time. A start time or a user in a field belongs to another command
when it is read.
**Choices:** a typed field in `ctx.storage` (add it to `ISocketCallStorage`) for data that services or other middlewares read; a
`WeakMap` keyed by the context, in a field of the class, for private data of the middleware.
**Find:** List assignments to `this.` in `onBefore`, `onAfter`, `onFinish` and `onAround`.
**Break:**
- a field is set in one hook and read in another one, on a class that is not `@NewInstance()`;
- a `Map` keyed by the request id or `conn.id` with no delete in `onFinish`.
**Not a break:** a counter for the whole process; a field set in `onRegister` or `resolve()`; a field of a `@NewInstance()` class
that `@UseSocketMiddleware` mounts, because it is built for each command.
**Lint covers:** a `WeakMap` or `Map` at module level in the code of a package (`no-module-state`).
**Source:** `docs/http-socket/04-command-pipeline.md`, "Per-command state", "State between middlewares".

### HTTP-SOCKETMW-06 (block): a replaced stage is unregistered, and keeps the duties of the old one

**Why:** Without the unregister both stages run. A new idempotency or ordering stage that does not set the fields of the context
breaks shutdown and retries.
**Find:** Look for classes that extend a stage (`SizeStage`, `RateStage`, `LookupStage`, `IdempotencyStage`, `OrderingStage`,
`PoliciesStage`, `ArgumentsStage`) or use the same `Order`. Look for `DI.unregister(<stage>)`.
**Break:**
- no `DI.unregister` of the replaced class;
- an overridden hook that does not call `super` and does not do the same work;
- `DI.unregister(PoliciesStage)` with no replacement that checks the policies;
- a `SocketDispatcher` subclass whose `callStorage` does not include the result of `super.callStorage(...)`.
**Not a break:** a new middleware between two stages, with its own class.
**Source:** `docs/http-socket/04-command-pipeline.md`, "Replace a built-in stage",
"`SocketDispatcher`: add fields to every call store".

## Changes inside the package

For pull requests that change `packages/http-socket/src`.

### HTTP-SOCKET-20 (block): each command gets exactly one reply

**Why:** A command with no reply makes the client wait until its timeout, and a durable command is sent again.
**Find:** In `dispatcher.ts`, `context.ts` and the stages follow every new path to the acknowledgement: success, throw, abort, a
result that cannot be encoded, and a failing metric, span or log line.
**Break:**
- a new `return` or `throw` before the reply, or a second reply after an abort;
- a metric, span or log call that can throw into the path of the reply.
**Not a break:** no reply for a frame without an acknowledgement. Tokens and places in flight are in `HTTP-SOCKETLIMIT-20`.
**Source:** `docs/http-socket/04-command-pipeline.md`, "Important behaviour".

### HTTP-SOCKET-21 (block): the order of the stages stays as documented

**Why:** Applications place their middlewares relative to `STAGE_ORDER`. Some neighbours also protect: the principal is checked
before a stored reply is given.
**Find:** Compare `STAGE_ORDER` in `interfaces.ts` and the `Order` of each stage with the table in the docs.
**Break:**
- a changed number, or two stages that swap;
- a stored reply that can be given before the check of the principal.
**Not a break:** a new stage in a gap, with its line in the docs in the same pull request.
**Source:** `docs/http-socket/04-command-pipeline.md`, "How it works", "Idempotency before policies", "Best practices".

### HTTP-SOCKET-22 (block): a new decorator is also known to the tools that read decorators

**Why:** The compiler, the manifest, the lint plugin and the client generator know socket decorators by name. One that they do not
know gives a manifest with no guard or no handler, and a client without the command.
**Find:** For a new or renamed handler, guard or argument decorator, look in the diff for `packages/compiler/src`,
`packages/manifest/src/inheritance.ts` and `packages/eslint-plugin-authz/src`.
**Break:** one of these still has the old list, and the pull request does not say why. Merging of parent and child descriptors in
`decorators.ts` changes, and `packages/manifest/src/inheritance.ts` does not.
**Not a break:** an argument decorator that an application makes with `SocketParameter`.
**Source:** `docs/http-socket/10-policies-and-access.md`, "Important behaviour"; `docs/http-socket/02-controllers.md`,
"Server-enforced contracts".

## Between subfiles

Report these to the lead, with the other file named:

- A new `ArgInputFilter` runs for socket payloads too, and its `route` is `undefined` there. See `arguments.md`.
- A changed command, event name or payload also changes the contract and the client. See `socket-client.md`.

## Features without a rule

- Names of handlers, duplicates, decorators on a method that is no handler, `execute` in a middleware: the start throws.
- Queries in a socket controller: the lint rule `no-query-in-controller`.
- `SocketHandlerRegistry` subclass with a rule of its own: free code of the application; the docs show one.
