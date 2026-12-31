# @spinajs/eslint-plugin-authz

For editing this package. Behaviour and API:
[docs/eslint-plugin-authz/README.md](../../docs/eslint-plugin-authz/README.md).

The rules match names of other packages as text, so nothing fails to compile when such a name changes: the rule stops
reporting, and an unguarded query or route passes lint.

## Test

From `packages/eslint-plugin-authz`:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm --timeout 60000 test/<file>.test.ts --bail`.
Without `--no-config` the whole suite runs. The type-aware suites need the longer timeout.

## Invariants

- **The name sets follow the packages they copy:** `QUERY_ROOTS`, `KEY_LIST_READS`, `READ_SHORTCUTS` and
  `EXECUTING_MEMBERS` the model statics and builders of `@spinajs/orm`; `ROUTE_DECORATORS` and `GUARD_DECORATORS`
  `http` and `authz-http`; the socket sets `http-socket`. A new member there needs an entry here.
- **`require-accessible` exempts what the runtime guard exempts:** a query for one primary key. Change it together with
  `isSingleObjectLoad()` in `packages/authz-orm`.
- **Only `require-accessible` reads types.** The other rules must run without `parserOptions`.
- **A class from a `.d.ts` has no decorators.** It counts as a resource only through the `resources` option.
- **No rule has a fix:** which permission a query needs is a decision the rule cannot make.

## Where a change reaches further

- **A new rule** goes into `rules`, and into `configs.recommended` or not on purpose (`test/plugin.test.ts`). Give it a
  section in `README.md`, where `docs.url` points, and a page in `docs/eslint-plugin-authz/`.
- **The root `eslint.config.mjs` lints this repository with the compiled `lib/`.** Rebuild the package before you judge
  a change by `npm run lint`; a stricter rule reports in other packages.
- **`spinajs doctor` has its own version** of two rules, AUTHZ003 (sockets) and AUTHZ004 (jobs), in
  `packages/compiler/src/doctor/rules/`.
