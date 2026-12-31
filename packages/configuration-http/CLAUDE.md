# @spinajs/configuration-http

For editing this package. Behaviour and API:
[docs/configuration-http/README.md](../../docs/configuration-http/README.md), one page per feature.

Configuration values hold secrets and steer the whole application. A mistake shows a secret, or stores a value the
application cannot read back on its next boot.

## Test

From `packages/configuration-http`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

- A route test boots with `startApp()` and ends with `stopApp()` from `test/support/app.ts`, skips
  `DbConfigSourceBotstrapper` (its timer keeps polling) and sends requests with `req(user)` from `test/common.ts`.
- `testConfig()` replaces the whole configuration and applies no schema defaults. A key the code starts to read must be
  added there.
- Rows of one `insert([...])` must share the same keys, or sqlite refuses the statement: build them like `seed()` does.
- Every start logs `Failed to connect to database for configuration source`. It is expected here.

## Invariants

- **The controller file imports `../bootstrap.js`.** An application reaches this package through the controller scan and
  may never import its entry; without the import `DbConfig` is unguarded (`controller-scan-hooks.test.ts`).
- **Load one entry as `SYSTEM`, then check the row, and answer 404 to a refusal**, as `entryFor` does. A 403 there tells
  a caller which slugs exist.
- **Serve shared rows only, and compare `Scope` in memory after the query.** MySQL compares without case. Every route
  gets its scope from `requestScope()`, which refuses a request that reads a branch.
- **Check `configuration:manage` before the values.** A validation message would otherwise describe a field the caller
  may not change (`manage-permission.test.ts`).
- **Validate without coercion.** The value is stored as sent, so one that only passes after coercion cannot be read back
  as its type (`value-json-type.test.ts`).
- **The detail of a `SchemaCompileError` goes to the log, never to the client.** This holds for the route and for
  `ConfigFileUploads`.
- **Zero affected rows is not a success.** Write through `updateEntry()`; it throws `ConfigWriteRefused`.
- **`accept()` always removes the temp file, and never removes a stored file it did not write.** After
  `ResourceDuplicated` or `Forbidden` the file under that name belongs to somebody else (`uploads.test.ts`).

## Where a change reaches further

- **A route, status or body** is also in the JSDoc of the route, which becomes the OpenAPI text, and in docs page 01.
- **A permission or the role `admin.configuration`** is named in the role configuration of applications, in docs page 04
  and in recipe 02.
- **The exported helpers** (`validateEntryValue`, `configFileOptions`, `checkFileRules`, `storedFileName`) are what
  projects build their own routes from: `ConfigFileUploads` has no route in this package.

## Old patterns

They break the rules of `using-di`, `using-http` and `using-testing`. Do not copy or extend them: the loose functions
`validateEntryValue()` and `requestScope()`, which do the work of a service; the two `catch` blocks that turn a
`SchemaCompileError` into an answer; `DI.clearCache()` in `uploads.test.ts` and `value-json-type.test.ts`.
