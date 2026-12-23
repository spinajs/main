# @spinajs/exceptions

For editing this package. Behaviour and API: [docs/exceptions/README.md](../../docs/exceptions/README.md).

About 105 packages depend on this one, and `@spinajs/http` turns a class into a status and a public response body.

## Test

From `packages/exceptions`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. Suite: `npm test`.

## Invariants

- **No imports.** `@spinajs/util` depends on this package.
- **`name`, `inner` and `cause` are non-enumerable**, so that `{ ...err }` and `JSON.stringify` do not carry the cause.
- **`CodedHttpException` has exactly three own enumerable fields**: `status`, `code`, `details`. An invalid status
  throws `UnexpectedServerError`; `InvalidArgument` would answer 400 for a server bug.
- **The helpers in `describe.ts` never throw**, also for a `Proxy` or a throwing getter, and `errorMessage` never prints
  the contents of an object, which can hold a secret.

## Where a change reaches further

- **Class names are API.** `@spinajs/http` finds the response by class name along the prototype chain
  (`__resolve_error_response__` in `packages/http/src/error.ts`) and builds the body's `title` from it. A rename or a
  changed parent changes the answer; `isErrorOf` compares the name too.
- **A new class answers 500** unless its parent is mapped. Give it a `@HandleException` entry in
  `packages/http/src/response-methods/` and, where sockets answer it, a `@HandleSocketException` entry in
  `packages/http-socket/src/errors.ts`. Add it to the tables in `docs/exceptions/01-exception-classes.md` and
  `03-http-error-mapping.md`.
- **A new field does not reach the client by itself.** `toProblem` (`packages/http/src/problem.ts`) sends a string
  `code` and the fields listed in `http.errors.includeFields` or a static `problemFields`.
- **Two copies of this package can be loaded.** http still finds the response by name, but its `instanceof` checks drop
  `code`, `details` and the own status of the other copy's error. Test a caught error with `isErrorOf`.
