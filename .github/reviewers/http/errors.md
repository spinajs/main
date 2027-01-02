---
area: http
paths:
  - 'packages/exceptions/src/**'
  - 'packages/http/src/error.ts'
  - 'packages/http/src/problem.ts'
  - 'packages/http/src/exceptions.ts'
  - 'packages/http/src/errors/**'
  - 'packages/http/src/middlewares/ErrorHandler.ts'
  - 'packages/http/src/middlewares/NotFound.ts'
imports:
  - '@spinajs/http'
  - '@spinajs/exceptions'
symbols:
  - 'HandleException'
  - 'OnError'
  - 'ErrorHandlerService'
  - 'CodedHttpException'
  - 'withProblemFields'
  - 'toProblem'
  - 'problemFields'
  - 'problemType'
  - 'answeredAsServerError'
  - 'NotFoundMiddleware'
  - 'ErrorHandlerMiddleware'
  - 'BaseController'
  - 'AuthenticationFailed'
  - 'BadRequest'
  - 'Forbidden'
  - 'InvalidArgument'
  - 'InvalidOperation'
  - 'ResourceNotFound'
  - 'ResourceDuplicated'
  - 'ConcurrencyConflict'
  - 'LimitExceeded'
---

# HTTP reviewer: errors

Which exception a service throws, how it becomes a status and a problem body, what the client may read in it, and handlers with
`@OnError`. The answer of an action that did not fail is in `responses.md`. The errors inside a 400 of the validation are in
`validation.md`. The same exceptions on a socket are in `socket-handlers.md`. `@response` and the API document are in `api-docs.md`.

## Read first

- `../_common.md`
- `packages/exceptions/CLAUDE.md` or `packages/http/CLAUDE.md`, when the pull request changes that package
- `docs/exceptions/README.md`, then `01-exception-classes.md`, `02-domain-exceptions.md`, `03-http-error-mapping.md`,
  `04-error-helpers.md`
- `docs/http/11-error-handling.md`, for coded errors and `@OnError`

## Which exception

### HTTP-ERROR-01 (block): the exception class says who has to change something

**Why:** the class decides the status. A mistake of the client as 500 wakes up the operators and is not explained to the client. A
fault of the server as 400 is never repaired, because 4xx answers are not logged as errors.
**Choices:**

| Option | Status | Fits | Does not fit |
| --- | --- | --- | --- |
| `InvalidArgument`, `ValidationFailed` | 400 | the caller sent a wrong value | the value came from configuration, a stored row or another system |
| `BadRequest` | 400 | the request as a whole is wrong | one named value is wrong: `InvalidArgument` |
| `AuthenticationFailed` | 401 | nobody is logged in | somebody is logged in and may not do this |
| `Forbidden` | 403 | logged in, and not allowed | |
| `ResourceNotFound` | 404 | the named thing is not there, or must look so | an empty list |
| `ResourceDuplicated`, `ConcurrencyConflict` | 409 | the name is taken; the row changed since it was read | the input has a wrong form |
| `LimitExceeded` | 413 | the body or the work is too large | too many requests: 429, see `limits.md` |
| `InvalidOption`, `InvalidConfiguration` of `@spinajs/configuration` | 500 | a wrong setting; thrown at startup | a request |
| `InvalidOperation`, `MethodNotImplemented`, `NotSupported` | 500 | the code is used in a wrong way | the state of a record refuses the action |
| `UnexpectedServerError`, `IOFail`, `ConnectionNotFound` | 500 | a dependency or the server failed | |
| `CodedHttpException` | 400 to 599 | the client branches on a code, see HTTP-ERROR-09 | |

**Find:** list each new `throw` that a request can reach. Ask what the client can do about it, and compare with the status. Then
look for a value of the client that may be missing and is used at once: `signature.length`, `Buffer.from(header, 'hex')`.
**Break:**
- `throw new Error(...)` or a class without a mapping for a case that correct clients meet: 500 and a warning;
- `InvalidOperation` for a state such as "already paid", or `InvalidArgument` for a fault of the server;
- the same case has another status than its neighbour in the same package;
- a missing or wrong value of the client ends in a `TypeError`, so in 500.
**Not a break:** 404 instead of 403 to hide that a record exists. An unmapped class for a fault of the server: 500 is right. A
domain class for a state that refuses the action, such as `InvoiceLocked`, with 403 or 409: the docs show both. A class that means
500, while `@OnError` gives the right status on every route that can throw it: report it as `fix`, as the next caller gets the
500.
**Source:** `docs/exceptions/01-exception-classes.md`, "Semantic subclasses and their HTTP status";
`docs/exceptions/02-domain-exceptions.md`, "Which base class to extend".

### HTTP-ERROR-02 (block): an error gets its answer by the mechanism that fits its reach

**Why:** a mapping is for the whole process and a handler is for some routes. A `catch` in an action is for one call, and skips the
log line, the problem body and the error handlers.
**Choices:**

| Option | Fits | Does not fit |
| --- | --- | --- |
| a class that extends a mapped one | the status of the parent is right; clients get the new name as `title`. `type` stays `about:blank` without a `static problemType` | another status |
| `@HandleException(Mine)` on a class that extends a response | a new status or headers for your own exception | a shipped exception, see HTTP-ERROR-10 |
| `HandleException(Mine)(NotFound)` | your own exception, a shipped response | the API document must list it: it also needs `@response` |
| `@OnError(Cls, fn)` on a controller or route | the answer differs for these routes only | every route needs it |
| `ErrorHandlerService` in `http.errors.handlers` | every route of one application | a package: the application owns the list |
| `static problemFields` or `withProblemFields(err, {...})` | the status is right, the body needs one more field | |
| `CodedHttpException` | a closed list of codes that clients branch on | one status without a code |
| return a response, `return new NotFound(...)` | an expected result of the action, without an exception | inside a `catch` |

**Find:** for each new exception name the option, and where the decision is made.
**Break:**
- the option does not fit, by the table;
- a service, model or repository imports a response class or sets a status: it throws an exception, `http` picks the answer;
- a new mapping or handler repeats what an ancestor class has already.
**Not a break:** another option than the one you would take.
**Lint covers:** `repo/no-caught-reply` reports an error reply or another error that a `catch` of a controller gives. It does not
see services, policies, middlewares, `.catch()` callbacks, and a `catch` that answers success: check these by hand.
**Source:** `docs/http/11-error-handling.md`, "Error map: custom implementation", "Route error handlers" and "Best practices";
`docs/exceptions/recipes/04-custom-http-status.md`, "Variations".

### HTTP-ERROR-03 (block): a `catch` translates only the error it knows, and keeps it

**Why:** a wide `catch` turns a lost database connection into "already exists". The client does not try again, and no log shows the
cause.
**Find:** read each `catch` and `.catch()` between the action and the failing call. What does it test, throw and return?
**Break:**
- every error becomes one exception, without a test of class or code;
- the other errors are not thrown again;
- the new exception does not get the old one as `inner`;
- the block returns success, `null` or an empty list, and the caller cannot see that the work failed.
**Not a break:** the cause stays out of the message on purpose and goes into `inner`. Best-effort work that logs the whole error.
**Lint covers:** `repo/keep-the-cause` reports `new X(err.message)` without the error. It does not see an error that is dropped.
**Source:** `docs/exceptions/01-exception-classes.md`, "Best practices" and "Patterns and antipatterns";
`docs/http/11-error-handling.md`, "Patterns and antipatterns".

    // bad
    try { await team.insert(); } catch { throw new ResourceDuplicated('name is taken'); }

    // good
    catch (err) {
      if (!isErrorOf(err, UniqueViolation)) throw err;
      throw new ResourceDuplicated('name is taken', err);
    }

### HTTP-ERROR-04 (block): a message that reaches the client holds nothing internal

**Why:** `detail` of the answer is the message. Production hides it only for a 500 made by `ServerError`. Every 4xx, a 503 made by
`ServiceUnavailable` and every `CodedHttpException`, also with 5xx, send it as it is.
**Find:** read the text of each exception that ends in such an answer, with everything put into it.
**Break:**
- the message holds SQL, a table, a file path, a host, a key, a stack, or the message of a library or driver;
- the message of a login, reset or invitation tells whether the account exists;
- the message of a 404 or 403 names an owner, tenant or field that the caller may not see;
- a secret that the client sent is repeated.
**Not a break:** the internal text is in `inner` or in the log. The id that the client itself sent.
**Source:** `docs/exceptions/03-http-error-mapping.md`, "Important behaviour" and "Best practices".

    // bad: the client reads the address of the database
    throw new ServiceBusy(`storage failed: ${err.message}`);

    // good
    throw new ServiceBusy('storage is busy, try again', err);

### HTTP-ERROR-05 (block): only chosen fields of an exception go into the body

**Why:** a field that is listed is sent in every environment. `http.errors.includeFields` counts for every exception of the
application.
**Find:** read `static problemFields`, `withProblemFields()`, `includeFields` and the `details` of coded errors. Follow each value.
**Break:**
- a field holds a model, a row, a whole request, an error object, a token or a personal value;
- a package sets `http.errors.includeFields` in its own configuration: list the field on the class with `static problemFields`;
- a general name such as `data`, `details` or `value` is added to `includeFields`: classes of other packages have it too;
- a field called `type`, `title`, `status`, `detail`, `instance` or `message` is listed to change that part of the body: it is
  ignored.
**Source:** `docs/http/11-error-handling.md`, "Extra members"; `docs/exceptions/02-domain-exceptions.md`, "Patterns and
antipatterns".

### HTTP-ERROR-06 (block): a field that the client or the response class needs is in the body

**Why:** besides the message and a text `code` no field of the exception is sent. A response class gets that body, not the
exception. A field that nobody listed is `undefined`, and no test of the exception shows it.
**Find:** for each exception with own fields find who reads them: a client, `responseData` or the constructor of a response class, a
test, the docs.
**Break:**
- a documented or read field is not in `static problemFields`, `withProblemFields()` or `includeFields`;
- a `Retry-After` or another header is built from a field that is not listed;
- a subclass has a `static problemFields` of its own and leaves out the fields of its parent: the lists are not joined;
- the class extends `Error`, and its `code` is not listed: only subclasses of `Exception` send it. A `code` that is no text is
  not sent either;
- the client needs the message, the code or a field of a class that answers 500 through `ServerError`: one without a mapping, or
  a subclass of `UnexpectedServerError` or `IOFail`. Production drops all of them, also listed ones. Map the class to another
  status, or use a coded error;
- a code is only in the text of the message, and the client must parse it.
**Source:** `docs/http/11-error-handling.md`, "Problem bodies" and "Extra members"; `docs/exceptions/03-http-error-mapping.md`,
"Error response: custom implementation".

    // bad: the response class reads retryAfterSeconds, the body never holds it
    export class TooBusy extends Exception { constructor(public retryAfterSeconds: number) { super('busy'); } }

    // good
    export class TooBusy extends Exception {
      public static problemFields = ['retryAfterSeconds'];
      constructor(public retryAfterSeconds: number) { super('busy'); }
    }

### HTTP-ERROR-07 (block): a response class for an exception can be built, found and rendered

**Why:** the handler builds it with `new ResponseClass(body)` and nothing else. A missing template or a module that nobody imports
shows up as a 500 in production, in place of the status that was wanted.
**Choices:** extend the shipped response with the same status. For 503 extend `ServiceUnavailable`, which keeps the message. Extend
`ServerError` only when production must hide the message. For 429 extend `TooManyRequests` and give its second argument the
`retryAfterSeconds` of the body: mapped as it is, it sets no `Retry-After`.
**Find:** read the constructor, the status, `_template` and the headers. Then find the import that loads the module at startup.
**Break:**
- the constructor needs a second argument, options or an injected service. An optional one is fine;
- `_template` names a file that is not in the folders of `__fs_http_response_templates__`: an HTML client gets 500;
- the module of the class with `@HandleException` is only imported as a type, or by nothing that starts with the application;
- a subclass overrides the getter `statusCode` and not the setter;
- the status does not fit the table of HTTP-ERROR-01.
**Source:** `docs/exceptions/03-http-error-mapping.md`, "Error response: custom implementation" and "Important behaviour";
`docs/exceptions/recipes/04-custom-http-status.md`, "Pitfalls".

### HTTP-ERROR-08 (block): the name of an exception class is used once

**Why:** the mapping is found by the class name, along the parents. Two classes with one name share one answer, and a class called
`BadRequest` or `Forbidden` in another package takes an answer that it never asked for.
**Find:** for each new class that extends an exception, compare its name with the exceptions of `packages/*/src`.
**Break:**
- another exception has the same name;
- a mapped name of `@spinajs/exceptions` is used for a class with another meaning;
- a build that shortens class names is added for server code.
**Source:** `docs/exceptions/02-domain-exceptions.md`, "Important behaviour"; `packages/exceptions/CLAUDE.md`, "Where a change
reaches further".

### HTTP-ERROR-09 (block): a coded error has a closed list of stable codes

**Why:** clients branch on `code`. A code that changes, or that is made from data, breaks them without a compile error.
**Find:** read each `new CodedHttpException(...)` and each subclass: status, code, message, `details`, `inner`.
**Break:**
- the code is made from data or from a message, or a code that clients know is renamed;
- the package throws the base class with a text as the code, also when it is one fixed code. Make one subclass with the union of the
  allowed codes;
- the status is not between 400 and 599: the client gets 500;
- `details` holds a value that JSON cannot hold, or internal data: they are always sent, in production too;
- the code of a library or driver (`ECONNREFUSED`, `23505`) is used as the code.
**Not a break:** a package that does not depend on `@spinajs/http`: the class comes from `@spinajs/exceptions` for that reason.
**Source:** `docs/exceptions/recipes/03-stable-error-codes.md`, "Steps" and "Pitfalls"; `docs/http/11-error-handling.md`, "Coded
errors".

    // good
    export type SeatCode = 'seat.taken' | 'seat.closed';
    export class SeatError<TDetails = unknown> extends CodedHttpException<SeatCode, TDetails> {}
    throw new SeatError(409, 'seat.taken', 'the seat is taken', { seat: 12 });

### HTTP-ERROR-10 (block): a package does not change the answer of a shipped exception

**Why:** there is one map for the process. `HandleException(Forbidden)(NotFound)` in one package turns every 403 of the application
into 404.
**Find:** read the first argument of each `HandleException`. Is the class declared in this package?
**Break:**
- it is a class of `@spinajs/exceptions`, of another package, or `Error`;
- an abstract parent with subclasses in other packages is mapped.
**Not a break:** the package that owns the class, or `packages/http/src/response-methods/` for the shared ones. An application that
decides this for itself. For some routes use `@OnError`.
**Source:** `docs/exceptions/recipes/04-custom-http-status.md`, "Variations"; `docs/exceptions/03-http-error-mapping.md`, "Override
a shipped mapping".

### HTTP-ERROR-11 (block): a replaced `NotFoundMiddleware` or `ErrorHandlerMiddleware` overrides `reply()` only

**Why:** both are found as services when `HttpServer` starts. The parent handles logging, started replies and the place in the
chain.
**Find:** look for classes that extend them, and for the `DI.register(...).as(...)` and where it runs.
**Break:**
- the class defines `after()`: startup fails;
- the class is registered after `HttpServer` resolved, or without `.as(NotFoundMiddleware)` or `.as(ErrorHandlerMiddleware)`;
- `reply()` of the error handler does not log the error, neither itself nor through `super.reply()`;
- the page repeats the path of the request;
- it is used for one exception: map the exception.
**Source:** `docs/http/11-error-handling.md`, "Services and extension points" and "Important behaviour".

### HTTP-ERROR-12 (block): a caught error is recognised in a way that works

**Why:** an error can be wrapped in `inner`, and a class can be loaded twice. A test that misses gives a 500 for a known case.
**Choices:**

| Option | Fits |
| --- | --- |
| `err instanceof Cls` | the class comes from the same copy of the package, and the error is not wrapped |
| `isErrorOf(err, Cls)` | the class can be loaded twice, or comes from another package |
| `someCause(err, test)` | the error can be wrapped by a service or a driver |
| `errorCode(err)` | Node and driver errors with a `code` |

**Find:** follow the error from the throw to the test. Who wraps it on the way?
**Break:**
- the test reads `err.message`, or a part of it, while the error has a class or a code;
- the code looks at the outer error, and a layer between wraps it;
- `errorCode(err)` is compared with a number: it gives only text codes.
**Not a break:** a direct test of `.code` right around one call of Node, where nothing wraps the error.
**Lint covers:** `repo/no-helper-copies` reports a local copy of `errorCode`, `toError` and `errorMessage`, and a cast such as
`(err as Error).message`, in packages that depend on `@spinajs/exceptions`.
**Source:** `docs/exceptions/04-error-helpers.md`, "Important behaviour" and "Patterns and antipatterns";
`docs/exceptions/01-exception-classes.md`, "Patterns and antipatterns".

## Handlers with `@OnError`

### HTTP-ONERROR-01 (block): a handler gives its result back with `return`

**Why:** an error that a handler throws is logged by its name only, and the client gets the answer of the first error. The handler
looks right and has no effect.
**Choices:**

| Result | Effect | Fits |
| --- | --- | --- |
| a response (`return new Conflict(...)`) | it is sent, no other handler runs | a body or status of your own |
| an `Error` | it takes the place of the first one and goes through the map | another exception has the right answer |
| nothing | the next handler, then the map | the handler only watches or counts |

**Find:** read every path through the handler, also the calls that can fail.
**Break:**
- `throw` inside the handler to change the error;
- a path for an error that the handler does not know returns a response;
- the new error stands for a fault of a dependency or an unknown error, and does not hold the old one as `inner`;
- the handler writes to `res` itself.
**Not a break:** a known domain error that becomes a coded error without `inner`, as the docs show.
**Source:** `docs/http/11-error-handling.md`, "Route error handlers" and "Order".

    // bad: logged and dropped, the client still gets the 500
    @OnError(StripeError, (err) => { throw new ServiceBusy('payments are down', err); })

    // good
    @OnError(StripeError, (err) => new ServiceBusy('payments are down', err))

### HTTP-ONERROR-02 (block): class and stage of a handler are as narrow as its purpose

**Why:** without `stages` a handler also gets refusals of policies and errors of the arguments. `@OnError(Error, ...)` that answers
turns a 403 and a 400 into its own answer.
**Find:** list what each handler catches: the class and its subclasses, and the stages `policy`, `middleware`, `arguments`,
`action`, `after`. Order them: route, controller, application, top to bottom in each.
**Break:**
- `Error` or `Exception` is caught and answered without `stages`, and the routes have a policy or a schema;
- a handler for errors of the service has no `stages: ['action']` and its class is also thrown by a policy or a hydrator;
- a wide handler stands above a narrow one that can then never run;
- one of two classes with the same name is meant: handlers compare with `instanceof`, the map compares names.
**Not a break:** a wide handler that returns nothing.
**Source:** `docs/http/11-error-handling.md`, "Route error handlers" and "Order".

### HTTP-ONERROR-03 (block): a handler is used only for errors of the route chain

**Why:** handlers see only errors of the route: its policies, middlewares, arguments, action and `after`. A broken JSON body, a body
that is too large, CORS, the global limit and the login middlewares fail earlier, and no handler runs.
**Find:** for the class in `@OnError` or `http.errors.handlers` find the code that throws it.
**Break:** the error is thrown by a server middleware or a body parser. Map the class with `@HandleException`, or replace `reply()`,
see HTTP-ERROR-11.
**Source:** `docs/http/11-error-handling.md`, "Order" and "How it works".

### HTTP-ONERROR-04 (block): a handler for all routes is registered, listed and keeps no request data

**Why:** there is one instance for all requests. A name in `http.errors.handlers` that is not registered stops the startup with
`InvalidOption`. A handler that is registered and not listed never runs.
**Find:** look for classes that extend `ErrorHandlerService`, `@Injectable(ErrorHandlerService)` and the `http.errors.handlers`
list.
**Break:**
- the class is not in the list `{ service: '<name>' }`, or nothing imports its module before the server starts;
- a field holds the error, the user or the request between calls;
- `on` is `Error`, `handle()` answers, and no `stages` are set, see HTTP-ONERROR-02;
- a package ships the entry in its own configuration, and it changes answers of routes that are not its own.
**Source:** `docs/http/11-error-handling.md`, "App-wide handlers".

## Changes inside the packages

### HTTP-ERROR-20 (block): `toProblem()` alone builds an error body, and it leaks nothing

**Why:** every error answer of every application goes through it.
**Find:** for a change of `problem.ts`, `error.ts`, `ServerError` or a response class write down the body of: a mapped 4xx, a plain
`Error`, an error of Node with `code` and `path`, and a 503, each in production and in development.
**Break:**
- a place outside `toProblem()` builds a body with `detail` or `errors`;
- the stack, the `code` of a system error (`syscall`), or a field that is not listed gets into the body;
- a 500 in production shows message, code or fields;
- a listed field can replace a reserved name;
- a coded error loses its message, code or `details` in production.
**Not a break:** the fixed bodies of refusals before the route: CSRF, same origin, bot check and throttle.
**Source:** `docs/exceptions/03-http-error-mapping.md`, "Important behaviour"; `docs/http/11-error-handling.md`, "Problem bodies";
`packages/http/CLAUDE.md`, "Invariants".

### HTTP-ERROR-21 (block): the map is read by class name, from the class up to its parents

**Why:** packages can be loaded twice, so a comparison of classes misses. Without the parents each subclass would answer 500.
**Find:** read changes of `__resolve_error_response__`, `HandleException` and `HTTP_ERROR_MAP`.
**Break:**
- a lookup by identity, or one that stops at the class itself;
- a parent wins over the exact class;
- a class without a mapping gives something else than 500 and a warning;
- a class in `response-methods/` is not loaded by the index of the package.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/exceptions/03-http-error-mapping.md`, "Important behaviour".

### HTTP-ERROR-22 (block): the log of an error has the right level and no data of the request

**Why:** scanners cause thousands of 401 and 404 answers. A query string can hold a reset token.
**Find:** read each log call in `ErrorHandler.ts`, `NotFound.ts`, `error.ts` and the parsers.
**Break:**
- 401 and 404 above `debug`, other 4xx above `warn`, or a 5xx below `error`;
- `req.originalUrl` or `req.url` instead of `loggableUrl(req)`;
- the body, a header or the message of a body parser, which quotes the body, is logged.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/11-error-handling.md`, "How it works".

### HTTP-ERROR-23 (block): an error after the start of an answer ends the connection

**Why:** a second answer on a started one throws, or gives the client a broken file that looks complete.
**Find:** in each changed path ask: can headers be sent already, and does an `await` stand between the test and the write?
**Break:**
- a body or status is written without a test of `res.headersSent`;
- the connection is closed in a normal way after a part was sent: it must be destroyed;
- after an `await` the code does not ask `repliedInPlace(res)` again.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/11-error-handling.md`, "Important behaviour".

### HTTP-ERROR-24 (block): `@spinajs/exceptions` stays small and safe to log

**Why:** about 105 packages depend on it, and its errors are put into logs and JSON in every application.
**Find:** look at imports, at new fields, and at what `JSON.stringify(err)` gives.
**Break:**
- an import of another package or of Node;
- `inner`, `cause` or `name` can be seen in `JSON.stringify`;
- `CodedHttpException` gets a fourth field that JSON shows;
- a helper of `describe.ts` can throw: it must accept every value, also one whose getters throw.
**Source:** `packages/exceptions/CLAUDE.md`, "Invariants".

### HTTP-ERROR-25 (block): an added, moved or renamed exception brings everything that depends on its name

**Why:** the name and the parent are public: answers, the client and applications depend on them.
**Find:** for each change of a class compare the mapping in `packages/http/src/response-methods/`, the one in
`packages/http-socket/src/errors.ts`, and the tables in `docs/exceptions/01-exception-classes.md` and `03-http-error-mapping.md`.
**Break:**
- a class is renamed or gets another parent without a changeset that says so: its status changes;
- a new class for client mistakes has no `@HandleException`;
- a new class that socket handlers throw has no `@HandleSocketException`: the client sees `internal`;
- one of the tables does not have it.
**Source:** `packages/exceptions/CLAUDE.md`, "Where a change reaches further".

### HTTP-ONERROR-20 (block): a handler that fails never hides the first error

**Why:** handlers are code of the application, and run when something is already wrong.
**Find:** read changes in `packages/http/src/errors/on-error.ts` and in the route chain that marks the stage.
**Break:**
- an error of a handler is sent to the client, or stops the log of the first error;
- a stage has no mark, or the mark of the one before it;
- the order route, controller, application changes;
- a second handler runs after a response was returned;
- `answeredAsServerError()` and the status that is sent can differ: telemetry would count another result.
**Source:** `docs/http/11-error-handling.md`, "Order" and "Services and extension points".

## Features without a rule

- `http.FatalTemplate` and `http.AcceptHeaders`: a choice of the application; `responses.md` has content types and templates.
- Errors after a stream or event stream has started: `responses.md`; the package side is HTTP-ERROR-23.
- `@response` for a mapped error and the error schemas in the API document: `api-docs.md`.
- `@HandleSocketException` and the codes of a socket: `socket-handlers.md`.
- Errors in logs: `repo/error-as-object` reports a logged text in place of the error; the rest is the area `log`.
- `DI.clearRegistry()` in a test drops mappings: area `testing`.
- `isCrash()`: a small reader without a pitfall of its own.
- `describeError()` and `errorClassOf()` choose how much of an error a log line gets. Where a message can repeat a secret, only
  the class is logged: area `log`, and `repo/error-as-object` in the `authn*` packages.
- `static problemType`: a link to a page about the error; no wrong use is known.
- `EntityTooLargeException` and `UnsupportedMediaTypeException`: thrown by the body parsers of `http`. `JsonValidationFailed`
  (400) and `ExpectedResponseUnacceptable` (406) are mapped classes that new code has no reason to throw.
- `createOnErrorHandler()`, `runErrorHandlers()`, `resolveConfigErrorHandlers()`, `stageOf()`, `isProblem()`,
  `PROBLEM_DETAILS_SCHEMA`, `GENERIC_DETAIL`: building blocks for a package that runs a route chain of its own.
