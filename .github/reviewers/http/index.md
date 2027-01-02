---
area: http
---

# HTTP reviewer: lead

The HTTP area is larger than one agent can check well. You lead it: you choose the subfiles, start one subagent for each, check the
rules on this page yourself and give one verdict.

## Subfiles

| File | Covers | Features in rule ids |
| --- | --- | --- |
| `controllers.md` | controllers, routes, discovery, mounting, overriding, the controller cache, route chain building blocks | `CONTROLLER`, `DISCOVERY`, `CHAIN` |
| `arguments.md` | route arguments, custom arguments, hydrators, input filters | `ARG`, `CUSTOMARG`, `HYDRATOR`, `FILTER` |
| `raw-input.md` | request headers, raw bodies and digests | `HEADER`, `RAWBODY` |
| `validation.md` | schemas, DTO limits, calls of `DataValidator`, validation errors | `SCHEMA`, `VALIDATOR` |
| `validation-sources.md` | schema sources and providers, formats and keywords, changes inside `validation` | `SOURCE`, `KEYWORD` |
| `errors.md` | exceptions to answers, `@HandleException`, `@OnError`, coded errors, problem bodies | `ERROR`, `ONERROR` |
| `responses.md` | response classes, cookies, data transformers, server-sent events, response contracts | `RESPONSE`, `COOKIE`, `TRANSFORM`, `SSE`, `CONTRACT` |
| `downloads-and-lists.md` | files and downloads, pages of a list, exports | `FILE`, `PAGING`, `EXPORT` |
| `uploads.md` | files and form fields, upload middlewares, uploaders, the lazy uploader | `UPLOAD`, `UPLOADER`, `LAZY` |
| `middlewares.md` | route, around and server middlewares | `ROUTEMW`, `SERVERMW` |
| `server.md` | start and stop of the server, request storage and tracing, redacting values for logs | `SERVER`, `STORAGE`, `REDACT` |
| `limits.md` | throttling, idempotency keys, deadlines, maintenance mode, concurrency limit | `THROTTLE`, `IDEMPOTENCY`, `DEADLINE`, `LOAD` |
| `guards.md` | policies, CORS, CSRF, same origin, cookies and headers as proof | `POLICY`, `CORS`, `CSRF`, `ORIGIN` |
| `client-and-bots.md` | client address, trusted proxies, address ranges, links built from the host, bot checks | `CLIENTIP`, `BOT` |
| `api-docs.md` | the OpenAPI document and Swagger UI of `http-swagger` | `APIDOC` |
| `socket-handlers.md` | socket controllers, handler arguments, the command pipeline | `SOCKET`, `SOCKETARG`, `SOCKETMW` |
| `socket-replies.md` | socket errors, stream replies, rooms and push | `SOCKETERROR`, `STREAM`, `ROOM` |
| `socket-access.md` | principals, revalidation, policies, access push | `SOCKETAUTH`, `SOCKETACCESS` |
| `socket-durable.md` | durable commands, limits, start and shutdown, several instances, metrics, configuration | `DURABLE`, `SOCKETLIMIT`, `SOCKETRUN` |
| `socket-client.md` | the wire protocol and the client | `WIRE`, `SOCKETCLIENT` |
| `session-stores.md` | choosing a session store, using and ending sessions, their cookie and lifetime | `SESSION` |
| `session-store-code.md` | own stores and subclasses, the session class and the issuer, changes inside the session packages | `SESSION` |

## Steps for the lead

1. Read `../_common.md`, this page and the front matter of each subfile. List the subfiles whose trigger matches a changed file.
   Add `downloads-and-lists.md` when a new route answers a list of rows: a list without paging has no name that a trigger can find.
2. Start one subagent for each of them, and for no other. Give it `../_common.md`, its subfile, the diff and the PR text. It reads
   no other subfile.
3. Check the rules below yourself. They need the whole chain of a request.
4. Read every finding of the subagents in the source. Drop what the code does not prove. Join findings with the same cause under the
   id that explains it best.
5. Give one report in the format of `../_common.md`. "Checked" names the subfiles that ran, and those that did not match.

When you cannot start subagents, go through the matching subfiles one after the other, and say so in the report.

## Rules between the subfiles

Each subagent sees one part of a request. These breaks show only when two parts are read together. Go through them even when every
subagent passed.

### HTTP-FLOW-01 (block): the record that is checked is the record that is read or changed

**Why:** The caller may edit ticket 7. The route checks ticket 7 and then changes attachment 99, which belongs to ticket 8. Every
part looks right when it is read alone.
**Find:** For each new or changed route with an id, write down three things: the id that the guard checks (`resource` of `@Access`,
`execute()` of a policy), the ids that the action takes, and the condition of the query in the service. For a route with two ids,
look for the place that ties the second one to the first.
**Break:**
- `/tickets/:id/attachments/:file` checks the ticket, and the service loads the file by `file` alone.
- The guard reads the id from the path, and the action changes the record named in the body.
- The guard that names the record is one of two alternatives: two `@Policy` at one place, or `@Policy` beside `@Access`, mean OR.
- `@Access('invoice:update')` with no `resource`, on a route that changes one invoice.
- An upload route checks the record, and the route that serves the file does not, or the other way round.
- `conditional: 'action'`, and neither the action nor its service applies the rest of the decision.
**Not a break:** the service loads the child through the parent, such as a query with both ids; the guard checks the child itself.
**Source:** `docs/authz-http/01-protecting-routes.md`, "Patterns and antipatterns", "Conditional allows";
`docs/http/recipes/04-accept-file-uploads.md`, "Pitfalls"; `docs/http/13-policies.md`, "How it works".

    // bad: the guard knows the ticket, the query does not
    @Get(':id/attachments/:file')
    @Access('ticket:read', { resource: fromParam('id', 'ticket') })
    public async download(@Param() _id: number, @Param() file: string) {
      return this.Tickets.attachment(file);
    }

    // good: a file of another ticket is not found
      return this.Tickets.attachment(id, file);

### HTTP-FLOW-02 (block): a route for another server has a signature check, the raw body and a limit together

**Why:** `@CsrfExempt()` takes away the one check that every route has. Without the signature anybody can send the event "paid".
**Find:** For each new `@CsrfExempt()` and each new entry in `http.csrf.exempt`, follow the request to the line that proves the
sender. Look at what the signature is computed over.
**Break:**
- The route changes data before the signature is checked, or no signature is checked.
- The signature is computed over `JSON.stringify(body)` and not over the bytes that were sent (`req.rawBody`).
- There is no limit: no `@RateLimit`, no rule of `http.throttle`, and no `@RateLimit({ config: false })` that says why.
- The sender repeats an event, and the route does its work twice: nothing looks up the id of the event in the same transaction that
  stores it, and `@Idempotent` does not help, because a foreign sender sends no key.
**Not a break:** a route that is called by programs with a bearer token.
**Source:** `docs/http/23-csrf-guard.md`, "Exempting a route"; `docs/http/18-throttling.md`, "Best practices".

### HTTP-FLOW-03 (block): one operation has the same guard and the same checks on each way in

**Why:** The HTTP route asks for `doc:update` on the document. The socket command that calls the same service asks only for a
signed-in user, so the weaker way is the real rule.
**Find:** Take the service method that the changed action or command calls, and list its other callers: controllers, socket
controllers, commands. Compare permission, resource, field filter, schema and limits.
**Break:**
- Another permission, or a check on the type on one side and on the record on the other.
- `fields: 'filter'` on one side only, for the same fields.
- A DTO limits a value on the route, and the schema of the command does not.
- A policy of `authn-http` that reads `AuthnSession`, such as `FreshAuth`, is moved to a socket command. Such a call has no session.
**Not a break:** a difference that the PR text explains by who uses that way in; an administrator route with a stricter guard.
**Source:** `docs/http-socket/10-policies-and-access.md`, introduction, "Important behaviour";
`docs/authz-http/01-protecting-routes.md`, "Best practices".

### HTTP-FLOW-04 (block): an exception from shared code has an answer on each way in

**Why:** HTTP and sockets have a map each. An exception that is known to one of them answers 500 or `internal` on the other. The
client then takes a normal refusal for a crash.
**Find:** For each exception that the changed service can throw, list who calls the service. HTTP looks the class up in the map of
`@HandleException`, a socket in that of `@HandleSocketException`. Both go up through the parent classes.
**Break:**
- A new exception extends `Exception` or `Error`, has a `@HandleException` response, and a socket command can throw it too.
- A socket command lets `ConcurrencyConflict`, `LimitExceeded` or `CodedHttpException` out. They have an HTTP answer and no socket
  mapping of their own.
**Not a break:** the class extends one that both maps know, such as `Forbidden` or `ResourceNotFound`; the service has callers on
one side only.
**Source:** `docs/http-socket/05-error-mapping.md`, "How it works"; `docs/http/11-error-handling.md`, "How it works".

### HTTP-FLOW-05 (block): a value that one route stores is still untrusted in the route that uses it

**Why:** The route that stores a value and the one that trusts it are often in two files. Each author thinks that the other one
checks.
**Find:** For each value of the client that the PR stores (file name, type, cookie, URL, HTML, header), find where it is read
again. For each stored value that the PR starts to use, find where it was written.
**Break:**
- `file.Type` or `file.Name` is stored at the upload, and the download uses it as content type or as part of a path.
- A cookie is set unsigned, and a policy or an argument of another route takes an identity or a tenant from it.
- A URL is stored without a check, and a later request or a job calls it.
- An `@JsonFile()` value is stored as it came, and another route returns it or works with its fields. It is not validated.
**Not a break:** `file.Name` that is stored as a label and sent back as JSON or as the download name; a type that can only be one
of a fixed list when it is stored. That the type is a claim of the client belongs to `uploads.md`.
**Source:** `docs/http/08-file-uploads.md`, "Important behaviour", "`IUploadedFile`"; `docs/http/20-cookies.md`, "Best practices".

### HTTP-FLOW-06 (block): a moved path moves every setting that names it

**Why:** These settings compare the path that the client requests. After a rename they match nothing, and no error says so: the
limit, the exemption or the body size is just gone.
**Find:** For each changed `@BasePath`, route path or `http.controllers.route.prefix`, look for the old path in configuration,
packages, clients and docs.
**Break:** the old path is still in one of these:
- `http.throttle.rules`, `http.bodyLimits`, `http.csrf.exempt`, `http.maintenance.allow`;
- a path that a policy or a server middleware compares;
- a client, a webhook that is registered at a partner, a page in `docs/`.
**Not a break:** `@RateLimit`, `@CsrfExempt()` and `@Policy` on the route itself. They move with it.
**Source:** `docs/http/18-throttling.md`, "Rules match the resolved path"; `docs/http/04-route-arguments.md`, "Body size limits";
`docs/http/23-csrf-guard.md`, "Exempting a route"; `docs/http/27-maintenance-mode.md`, "Configuration".

### HTTP-FLOW-07 (block): a cached reply fits the guards, the arguments and the response of its route

**Why:** A stored reply skips the action. Whatever the action decided for the first caller is given to the next one with the same
key.
**Find:** For each `@ResponseCache` that is added or changed, and for each change of a route that has one, read the decorators from
the bottom up, the arguments, the checks in the action and the response class.
**Break:**
- The action or its service checks a right itself, or filters rows by right, and the `ttl` is longer than a withdrawn right may
  still count.
- `scope: 'shared'` or `'tenant'`, and the reply depends on who asks. `sharedBecause` is a claim: check it against the code.
- The reply depends on a header or on a value in `req.storage`, and neither `vary` nor a `ResponseCacheKeyPart` names it.
- The route returns `PagedOk`, and its clients read `X-Total-Count` or `Content-Range`. They are missing on a stored reply.
- The route returns a file, a stream or HTML, which is never stored.
- A middleware decorator stands above `@ResponseCache`. The route then always runs uncached.
**Not a break:** a check in a policy or in `@Access`. Policies run on a stored reply too.
**Source:** `docs/cache-http/README.md`, "The key", "What is stored", "A stored reply on its way out", "Invalidation and failures".

### HTTP-FLOW-08 (block): a new `IdempotencyScopePart` is right for all who use it

**Why:** The part is made for one route, but the whole application gets it: `@Idempotent`, `@ResponseCache` and socket commands
build their keys from the same parts.
**Find:** For each new or changed part, read `partOf` and ask for each of the three users: is the value set when the key is built,
and does it have only a few values for one caller?
**Break:**
- The value changes with each request, such as a request id or a time. No key is ever found again, and a retry runs the action
  twice.
- The value is set by a middleware that runs for HTTP only, and the socket commands of the application need it too.
- A changed part is released without a word in the PR text. A repeat of a request from before the release runs again.
**Not a break:** a part that returns `undefined` outside its own feature.
**Source:** `docs/http/26-idempotency.md`, "`IdempotencyScopePart`: custom implementation"; `docs/cache-http/README.md`, "The key".
