---
area: http
paths:
  - 'packages/http/src/response-methods/**'
  - 'packages/http/src/transformers/**'
  - 'packages/http/src/response.ts'
  - 'packages/http/src/responses.ts'
  - 'packages/http/src/contract.ts'
  - 'packages/http/src/cookie.ts'
  - 'packages/http/src/caching.ts'
imports:
  - '@spinajs/http'
symbols:
  - BaseController
  - BasePath
  - 'extends Response'
  - IResponseOptions
  - RawJsonResponse
  - Coockies
  - clearCookie
  - DataTransformer
  - SseResponse
  - 'text/event-stream'
  - 'Set-Cookie'
  - CONTRACT_VALIDATOR
---

# HTTP reviewer: responses

You check what a route sends back: the response class, cookies, data transformers, event streams and response contracts. Files,
lists and exports belong to `downloads-and-lists.md`, errors to `errors.md`, hooks to `middlewares.md`, cookies as proof of a
caller to `guards.md`, the API document to `api-docs.md`. The reply cache `@ResponseCache` is another area.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md` and the skill `.claude/skills/using-http/SKILL.md`
- replies: `docs/http/10-responses.md`, without the sections on files, lists, exports and pages
- cookies: `docs/http/20-cookies.md` and "Cookies" in `docs/http/22-header-and-cookie-helpers.md`
- transformers: `docs/http/12-data-transformers.md`; event streams: `docs/http/30-server-sent-events.md`; contracts:
  `docs/http/31-response-contracts.md`

## The reply of an action

### HTTP-RESPONSE-01 (block): an action answers through a `Response`, not through `res`

**Why:** a direct write to `res` skips the `onAfter` hooks: caching, field filters and list headers do not see the reply. A path
that returns a plain object or nothing is HTTP-CONTROLLER-05 in `controllers.md`; a middleware that writes to `res` is
HTTP-ROUTEMW-07 and HTTP-SERVERMW-03 in `middlewares.md`.
**Find:** follow `res` from the action into the helpers and services that get it.
**Break:** the action, or what it calls, uses `res.json()`, `res.send()`, `res.sendFile()`, `res.end()`, `res.redirect()` or pipes
into `res`.
**Not a break:** the `execute()` of a `Response` class, which has to write. A third party handler that needs `res`.
**Lint covers:** `no-raw-request` reports `@Req()` and `@Res()` in an action. A `res` without a decorator is yours.
**Source:** `docs/http/10-responses.md`, "Patterns and antipatterns"; `.claude/skills/using-http/SKILL.md`, "Rules".

### HTTP-RESPONSE-02 (fix): the response class fits the content and the client

**Why:** a wrong class sends HTML to a script, drops cookies, or loses the type in the API document.
**Choices:**

| Class | Fits | Does not fit |
| --- | --- | --- |
| `Ok`, `Created`, `NoContent` | normal API answers; the client chooses JSON, HTML or XML with `Accept` | a script that must never get HTML |
| the classes for files, lists and exports | see `downloads-and-lists.md` | |
| `Json` | webhooks and other calls by scripts: always JSON | clients that use `x-data-transform` |
| `RawJsonResponse(status, data, options?)` | a protocol that fixes the body, such as a token answer | a reply with cookies: it sends none |
| `Xml` | a client that only reads XML; an object has one root key, a list or a scalar gets the root `<response>` | an object with several keys at the top: that is no valid XML |
| `TemplateResponse` | a page rendered from a template; needs the provider `__fs_http_templates__` | an API answer |
| `Redirect(url, status?, responseOptions?)` | another address, signed links included | an address from the request that nobody checked |
| a thrown exception | every refusal and failure that comes from a service | a normal result |

**Find:** name the client of the route: browser page, API client, webhook sender, another server. Compare it with the class.
**Break:**
- a webhook or machine route answers with `Ok`, so an `Accept` with HTML changes the body;
- a refused or failed request is answered with 200, such as `new Ok({ saved: false })`: throw, and the client gets a status;
- the text of a file or a CSV goes into `Ok`: a JSON client gets one quoted string. Use a class of `downloads-and-lists.md`;
- a status set by hand (`new Ok(data, { StatusCode: 201 })`) or a new class where a shipped one has this status and body;
- `Redirect` to a value of the request that is neither checked to be a path of the application (one leading `/`, not `//` or `/\`)
  nor compared with a list of allowed addresses.
**Not a break:** `Ok` for an API whose clients send `Accept: application/json`, `*/*` or nothing: they get JSON.
**Source:** `docs/http/10-responses.md`, "Response classes", "Content negotiation" and "Best practices"; for `Redirect`
`docs/authn-oidc/09-security.md`, "Callback checks".

### HTTP-RESPONSE-03 (block): the reply holds only fields that the caller may see

**Why:** the data goes through `JSON.stringify()` as it is. Every column of a model and every public field of a service object
becomes public, also the one that somebody adds next year.
**Find:** take the type of the value in `new Ok(...)`. For a model, a config object or an `Error` list the fields: hashes, tokens,
internal paths, data of other users.
**Break:**
- a model or service object is returned as a whole and has a field that is not for this caller;
- fields are removed one by one (`delete user.Password`), so a new field leaks by default;
- a relation is loaded for a check and then sent with the record.
**Not a break:** the field is `@Hidden()` on the model and the reply uses `dehydrate()`. The route has
`@Access(..., { fields: 'filter' })` and the field is in the domain's rules.
**Source:** `docs/http/10-responses.md`, "Important behaviour"; `docs/authz-http/06-field-filters.md`, "How it works".

    // bad: every column, and the hash
    return new Ok(await this.Users.get(id));

    // good: a list of what goes out
    const user = await this.Users.get(id);
    return new Ok({ Id: user.Id, Name: user.Name });

### HTTP-RESPONSE-05 (block): a custom response class awaits its data first and applies its options

**Why:** the base class sets status, headers and cookies, and gives a rejected promise to the error handler. A class that skips
this sends a 200 with a cut body, or loses the cookie that a middleware added.
**Find:** read `execute()`. Mark where data is awaited, where the options are applied and where the first byte is written.
**Break:**
- `execute()` writes before rejected data can throw (no `prepareResponse()`, no await);
- its constructor takes options, and it writes the body without `_setHeaders(res, this.options)` and
  `_setCoockies(res, this.options)`;
- the constructor does not pass the options to `super`, or the class declares `options` again and loses them;
- it overrides the getter `statusCode` without the setter, so a hook cannot change the status;
- a full copy of `execute()` where `_errorCode` and `_template`, or one call of `jsonResponse()`, would do.
**Not a break:** a class without an options parameter that sets its own headers, as `CsvResponse` in the docs, on a route where no
hook calls `setHeader()` of the reply.
**Source:** `docs/http/10-responses.md`, "`Response`: custom implementation" and "Functions behind the classes".

    // bad: status, headers and cookies of the options are lost
    res.type('text/csv').send(await this.build());

    // good
    const body = await this.build();
    _setHeaders(res, this.options);
    _setCoockies(res, this.options);
    res.status(this.statusCode).type('text/csv').send(body);

## Cookies

### HTTP-COOKIE-01 (block): a cookie that the server trusts is signed and read as signed

**Why:** the client can write any value into an unsigned cookie.
**Find:** for each cookie that is set, find where it is read, and ask what the value decides.
**Break:**
- the value decides something (owner, tenant, step of a flow, price) and has no `signed: true` in `Options`;
- it is set signed and read with `@Cookie()`, which gives `null`, or set unsigned and read with `@Cookie(true)`;
- it holds the data itself (a cart, a profile, rights) instead of a small id;
- a route checks a signature by hand. Another way to read cookies, such as a second secret, is a subclass of `FromCookie` with
  `DI.register(Mine).as(FromCookie)` before the first request.
**Not a break:** a value that only changes the view, such as theme or language, when it is validated on reading.
**Source:** `docs/http/20-cookies.md`, "Best practices", "Important behaviour" and "`FromCookie`: custom implementation".

### HTTP-COOKIE-02 (block): a cookie is set and cleared through the response options, with its own lifetime and attributes

**Why:** the options add the configured attributes and the signature. Without `maxAge` the cookie lives 15 minutes, which looks
like a random logout. The browser keeps a cookie that is cleared with another path or domain.
**Choices:** `Coockies` of `IResponseOptions` (this spelling): the normal way. `hostPrefixedCookie(name, value, options?)`: a
cookie of one host that decides who the caller is; not for a cookie that subdomains share.
**Find:** every `Coockies`, `res.cookie(`, `Set-Cookie` and `clearCookie` in the diff.
**Break:**
- `res.cookie()` or a `Set-Cookie` header by hand;
- no `maxAge` although the lifetime matters, or a `maxAge` in seconds: it is in milliseconds;
- `httpOnly: false` for a cookie that no script reads; `sameSite: 'none'` without a reason in the PR text;
- cookies on `RawJsonResponse`: it drops them without an error;
- a cookie cleared by an empty value or by attributes written a second time. Describe it once and give it to
  `clearCookie(cookie)`.
**Source:** `docs/http/20-cookies.md`, "Configuration"; `docs/http/22-header-and-cookie-helpers.md`, "Cookies".

    // bad: gone after 90 milliseconds, and has no signature
    return new Ok(data, { Coockies: [{ Name: 'flow', Value: id, Options: { maxAge: 90 } }] });

    // good: 15 minutes
    return new Ok(data, { Coockies: [{ Name: 'flow', Value: id, Options: { signed: true, maxAge: 15 * 60_000 } }] });

## Data transformers

### HTTP-TRANSFORM-01 (block): a transformer only changes the shape, never what the caller may see

**Why:** the client chooses it with the header `x-data-transform`. A client that leaves the header out gets everything.
**Choices:** another shape for one kind of client: `DataTransformer`. Fields that some callers may not see:
`@Access(..., { fields: 'filter' })`. Fields nobody may see: do not put them in the reply.
**Find:** read `transform()` and ask what the caller learns without the header.
**Break:** a transformer that removes or masks fields, and the plain reply of the route still holds something that the caller must
not see; a second route that runs the same query only to send another shape.
**Source:** `docs/http/12-data-transformers.md`, "Important behaviour" and "Patterns and antipatterns".

### HTTP-TRANSFORM-02 (block): a transformer is found by its name, accepts every shape and keeps the error fields

**Why:** the header can be sent to every negotiated route. A transformer that expects one shape turns other routes into a 500. The
generated client reads `status`, `detail` and `errors` of an error.
**Find:** the decorators of the class, `Type`, and the first lines of `transform()`.
**Break:**
- `@NewInstance()` on the class (it is never found), or no `@Injectable(DataTransformer)`;
- a `Type` that another transformer has: the first in the list wins;
- a class name that another class in the container has: the cache uses the name;
- `data.items.map(...)` without a check of the shape;
- `transform()` is `async`: the result is sent at once, so the body is `{}`;
- a subclass of `DefaultErrorTransform` drops these three fields, has another `Type` than `default-http-error-transform`, or adds
  a message that production hides.
**Source:** `docs/http/12-data-transformers.md`, "Important behaviour" and "Default error transform: custom implementation";
`docs/http/09-upload-middlewares-and-uploaders.md`, "Important behaviour".

## Server-sent events

### HTTP-SSE-01 (block): a stream releases what it holds and handles its own errors

**Why:** a timer of a closed stream runs until the process ends. An error in a timer or listener is caught by nobody and can stop
the process.
**Find:** in the handler of `SseResponse` list each timer, listener, subscription and iterator. Find its release and its `catch`.
**Break:**
- something is opened and `stream.onClose()` does not release it, a step that can throw stands between the two, or a loop does not
  look at `stream.Closed`;
- an `async` callback of a timer or listener without `catch`;
- an error ends the stream without an event for the client, or nobody logs it;
- the stream is not closed when the work is done. `EventSource` connects again, so the client needs a last event first.
**Not a break:** an error that the handler itself throws, or that its promise rejects with: the class logs it, sends `stream-error`
and closes the stream.
**Source:** `docs/http/30-server-sent-events.md`, "Important behaviour", "Best practices" and "Patterns and antipatterns".

    // bad: runs for ever, and a failed load is an unhandled rejection
    setInterval(async () => stream.send({ data: await this.load() }), 1000);

    // good: push() catches, logs, sends a last event and closes the stream
    const timer = setInterval(() => void this.push(stream), 1000);
    stream.onClose(() => clearInterval(timer));

### HTTP-SSE-02 (block): a long stream of protected data checks access again

**Why:** policies run once, when the stream opens. After a logout or a lost right the stream goes on.
**Find:** how long the stream lives, whose data it sends, and what happens to it when the session ends.
**Break:** data of a user, tenant or record goes over a stream without an end, and nothing checks the row or the session again or
closes the stream.
**Not a break:** a stream that ends with a short job. Public data. Each turn reads through a service that checks the row.
**Source:** `docs/http/30-server-sent-events.md`, "Important behaviour";
`docs/queue-http-progress/recipes/02-stream-job-progress-with-server-sent-events.md`, "How it works".

### HTTP-SSE-03 (fix): the source of the events works with several processes and a reconnect

**Why:** the event happens in one process and the browser is connected to another. A client that reconnects misses events.
**Choices:** progress of a queue job: `@spinajs/queue-http-progress`. Something changed in any process: `MessageBus`. Events that
must not be lost: stored rows, an `id` on each event, and `Last-Event-ID` on reconnect. Messages both ways:
`@spinajs/http-socket`.
**Find:** where `send()` gets its data, and who can produce that event.
**Break:**
- an `EventEmitter` or `Map` in memory, fed by something that runs in other processes too;
- events have an `id`, but nothing reads `Last-Event-ID`;
- old events are read with an `await` and the subscription starts after it, so events between the two are lost.
**Not a break:** a stream that sends the whole current state first after each connect: a lost event does no harm.
**Lint covers:** `no-module-state` and `no-own-listener-list` report most lists in memory.
**Source:** `docs/http/30-server-sent-events.md`, "Best practices" and "Progress of a job, with reconnect";
`.claude/skills/using-cache/SKILL.md`, "Rules".

### HTTP-SSE-04 (fix): an event stream uses `SseResponse` and tells the limits about itself

**Why:** the class sends the headers, the heartbeat and the end at shutdown. An open stream looks like a slow request.
**Find:** `text/event-stream`, `new SseResponse` and the decorators of its route.
**Break:** the format written by hand; no `@SlowThreshold(Infinity)` on the route; `HeartbeatMs: 0` without a reason; text from
users as plain `data` instead of a field of an object; text from users in `event` or `id`, where a line break throws.
**Source:** `docs/http/30-server-sent-events.md`, "API", "Important behaviour" and "Best practices".

## Response contracts

### HTTP-CONTRACT-01 (fix): the declared return type is the real answer, and only tests enforce it

**Why:** the API document, the generated client and the contract check read the declared type. Contract checks in production turn
a small difference into a 500.
**Choices:** `createTestApp({ contractTesting: ... })` or `installContractTesting()`: tests. An own `ContractValidator` under
`CONTRACT_VALIDATOR`: only when the schemas come from another place than the manifest.
**Find:** compare the declared type of each changed action with what every path returns. Look for `http.contractTesting`.
**Break:**
- the action declares `Ok<User>` and sends other fields, or declares `any`, `object` or `Response` on a public route, or a type
  cast hides the difference;
- `http.contractTesting.enabled` is on outside tests, or an own check of reply bodies is built beside it;
- a test that relies on the contract for a file, stream, HTML or XML reply: only bodies sent with `res.json()` are checked.
**Source:** `docs/http/31-response-contracts.md`, "How it works" and "Configuration"; `docs/testing/02-contract-tests.md`, "What
is checked".

## Changes inside the package

These rules are for a pull request that changes `packages/http/src`. Replies outside the response classes are HTTP-ROUTEMW-21 in
`middlewares.md`. New configuration keys, static imports of parsers and logged addresses are HTTP-SERVER-20, HTTP-SERVER-21 and
HTTP-REDACT-20 in `server.md`.

### HTTP-RESPONSE-20 (block): a response class that streams destroys the connection when it fails late

**Why:** after the headers, `end()` makes a cut file look complete, and a client or proxy keeps it.
**Find:** in a changed `execute()`, and in the functions of `responses.ts`, read the error path of every stream, file or iterator
that is written to `res`, first before and then after the first byte. Files are HTTP-FILE-20 in `downloads-and-lists.md`.
**Break:**
- `res.end()` or nothing after an error when `res.headersSent` is true;
- an error before the first byte that does not reach the error handler;
- a source that stays open when the client leaves.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/10-responses.md`, "Exports through `Accept`", "Failures".

### HTTP-RESPONSE-21 (fix): the first type argument of a response class is its body

**Why:** the API document, the manifest and the client take the schema of the reply from that argument.
**Find:** the type arguments of each new class in `response-methods/`. Whether the API document knows a class for files or streams
is HTTP-APIDOC-20 in `api-docs.md`.
**Break:** the first argument is something else, such as an option or a row where the reply is a list.
**Source:** `docs/http/10-responses.md`, "List replies", "API documents".

## Features without a rule

- Cache headers of a reply (`no-store`, `private`, `public`, `Vary`): HTTP-ROUTEMW-11 in `middlewares.md`.
- Which replies `@Idempotent` can repeat: HTTP-IDEMPOTENCY-03 in `limits.md`.
- Classes for error statuses (`NotFound`, `Conflict`, `TooManyRequests`, `CodedHttpExceptionResponse`): `errors.md`.
- Files, downloads, `ETag` and 304, lists and exports: `downloads-and-lists.md`.
- Own HTML for status pages (`__fs_http_response_templates__`): a setting of the application.
- `retryAfterHeader()` and `basicAuthHeader()`: small helpers; a hand-made copy is a finding of the util area.
- `PureDataTransformer`, `AuthzFieldTransformer`: nothing to choose. `http.cookie.secret`: belongs to the application.
