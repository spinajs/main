# @spinajs/http

For editing this package. Behaviour and API, with the reasons: [docs/http/README.md](../../docs/http/README.md), one
page per feature. Read the page of the feature you change first.

23 packages depend on this one directly, and `packages/compiler` reads its decorators by name.

## Test

From `packages/http`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm --timeout 10000 test/<file>.test.ts --grep "<name>" --bail`.

- Keep `--no-config`: `.mocharc.json` names the whole `test/` glob, and mocha adds a file argument to it.
- A full run loads every file into one process and one root container. When a test fails only there, run its file alone
  before you look for the cause in your change.
- Boot with `httpApp()` from `test/common.ts`, `dispose()` it in `after`. `DI.clearRegistry()` drops the error map too.
- `boot-module-graph` and `no-typescript-at-runtime` test the built `lib/`: build this package first. `shipped-config`
  also reads the copied `lib/locales`: run `npm run copy` in the package after a compile.

## Invariants

- **Route chain:** `beforePolicy` middlewares, policies, `outer`, `inner`, arguments, action.
  Policies see raw input. `test/pipeline-order.test.ts` pins the order.
- **The policy gate:** policies of one `@Policy` are ANDed, stacked ones ORed, controller and route ANDed. It also runs
  after a `beforePolicy` middleware has answered, except for an `@Idempotent` replay and a passed deadline. A group
  with no enabled policy is dropped, never counted as passed. An unresolvable policy stops the boot.
- **Every reply goes through `reply-pipeline.ts`.** Send with `deliverReply()` or `sendReply()`, never `res.json()`: the
  hooks, `@Idempotent` replays and contract tests depend on it. After an `await`, check `repliedInPlace(res)`: a
  deadline may have answered already.
- **Once headers are sent, a failed reply destroys the connection.** Ending it would make a cut body look complete.
- **The error map keys by exception class name** and walks the prototype chain. An unmapped error is a 500 whose detail
  is hidden in production. Build error bodies with `toProblem()`; `code` leaves only for framework exceptions and
  classes that list it in `problemFields`.
- **Do not log or echo `req.originalUrl`, a body or a parser message.** Paths and queries carry tokens. Use
  `loggableUrl(req)`; a body parser failure answers a fixed text. One exception: the `Link` of a list reply repeats the
  path and query without credential keys (`requestLink()` in `response-methods/paged.ts`).
- **Request headers are hostile.** Read them with `strictHeader()` and add a new one to
  [25-untrusted-headers.md](../../docs/http/25-untrusted-headers.md). The client address is `req.storage.realIp`, the
  origin `requestOrigin()`, never `req.ip` or `X-Forwarded-*`. `http.trustProxy: true` means one hop, not every proxy.
- **CSRF is default-deny.** `CsrfGuard` skips a request only when every route that could serve it is `@CsrfExempt()`,
  and an unknown route is not exempt. Helmet's `referrerPolicy` stays `strict-origin-when-cross-origin`: with
  `no-referrer` a browser sends `Origin: null` on a same-origin form post, which the guard refuses.
- **A controller descriptor is shared by every boot in the process.** Put per-boot data on `controller.Routes`, not on
  `Descriptor.Routes`. Copy a new mutable field of `IRoute` in `detachInheritedRoutes()`, or a subclass changes its
  parent.
- **Both discovery modes give the same routes in the same order.** `FilesystemControllerSource` sorts a manifest's
  controllers with `inScanOrder()`.
- **Heavy parsers load on first use** (`src/lazy-modules.ts`): `typescript`, `formidable`, `csv` and `fast-xml-parser`
  have no static import, only `import type`.

## Where a change reaches further

- New or renamed parameter decorator: `PARAM_KINDS` in `packages/compiler/src/extractors/controllers.ts`, a rule in
  `wire.ts` beside it, `DERIVED_KINDS` in `src/route-args/manifest-schema.ts`, and
  `packages/http-swagger/src/param-types.ts`. `BUILTIN_SCHEMAS` in `controllers.ts` copies the `@PKey`,
  `@Uuid` and `@Cookie` schemas.
- New decorator that mounts a middleware: `FACTORY_MIDDLEWARES` in `packages/compiler/src/extractors/policies.ts`, and
  `documentation()` on the middleware for the API documents.
- Path rules live in `packages/manifest/src/route-path.ts`, shared by the server, `compiler` and `openapi`.
- New `http.*` key: type and default in `src/schemas/http.configuration.ts`, on each key of an object.
  `src/config/http.ts` holds only what the schema cannot: a joined list, a path, a value read without the schema.
- `src/index.ts` exports most modules with `export *`. A helper that drives request state stays out of the root:
  `test/public-exports.test.ts` lists the names.
