# @spinajs/authz-http-admin

For editing this package. Behaviour and API: [docs/authz-http-admin/README.md](../../docs/authz-http-admin/README.md).
The routes only translate: HTTP to a command or query, the result to a status. A mistake here lets a caller act as
someone else or leaks a share-link token.

## Test

From `packages/authz-http-admin`, one file or one test:
`npx mocha --no-config --extension ts --node-option experimental-specifier-resolution=node
--node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- **Suites that start an app need `lib/manifest.fragment.json`**, which `npm run compile` does not write. In a fresh
  tree (a test stops with `ENOENT ... manifest.fragment.json`), build and then run this once from the root:
  `npm run build:fragments -- --only authz-http-admin`.
- `swagger.test.ts` reads the JSDoc of the compiled controller: rebuild after a changed comment.
- Tests load the rbac handlers from the `src` of `authz-rbac`. An import of the package name as well registers each
  handler twice.

## Invariants

- **The actor is the request principal, never a field of the input.**
- **No permission, guard or conflict rule in this package.** `AuthzAdmin` checks each command, for in-process callers
  too; a second check here would drift from it.
- **`src/` does not import `authz-rbac`.** The routes serve any model that registers handlers and readers.
- **A route that can answer a link token has `@Middleware(NoStore)`**, on its error answers too.
- **Request schemas are closed, except the two attribute bodies (`dto/attributes.ts`), and their ids start with
  `authz.`.** The validation package then does not coerce, so `"false"` cannot become `true`.
- **A path parameter schema id is `authz.admin.param.<name>`.** `adminInputAnswer` takes the `field` of the 400 from it.
- **Every route takes `@AdminDomain()` and passes it on.** `guarded()` without it works on the configured domain, so a
  tenant's admin would write in another one, and no HTTP test notices.
- **The routes that take `@Body()` keep it.** `@AdminBody()` is `wire: none`: documents and clients would lose the body.
- **`@AdminDomain()` is resolved before the inputs** (`Priority` 10), so an unknown domain is refused before the input
  is checked.
- **`inputFailure()` never quotes a value of the input**, only the names of fields.

## Where a change reaches further

- **A new command kind**: its schema source, `COMMAND_KINDS` when the source is one of this package, `DATE_PATHS` in
  `routes/decode.ts` when it carries a date, and the count in `swagger.test.ts`.
- **The status of a refusal** comes from `packages/authz-http/src/admin-refusal.ts`, which `teams-http`, `tenancy-http`
  and `users-http` use too. `routes/status.ts` here only finds the failed command of a batch.
- **The JSDoc of a route is its OpenAPI text**: `@response` lines are what a client sees.
- **A custom route argument** is unknown to http-swagger and to the compiler (`wire: none`): describe it in
  `schemas/document.ts`.
- **The defaults of `authz.http.admin.domain` and `.basePath`** live in the schema of `@spinajs/authz-http`; those of
  `authz.http.admin.rateLimit` in `src/rate-limits.ts` here.

## Old patterns

They are being replaced. Do not copy or extend them; `using-http` has the rules:

- The `catch` in `guarded()` that turns a failure into a reply: use `@OnError`, as the controller already does for its
  arguments.
- `@AdminQuery()`, `@AdminBody()` and their own coercion: add no fourth argument of this kind. New input goes through the
  arguments of `@spinajs/http`.
- `schemas/document.ts` describes route arguments by hand: `http-swagger` reads the ones of `@spinajs/http` itself.

## Stays as it is

- A refused replay is answered in the action that takes the `idempotencyKey`, not by a general error handler.
