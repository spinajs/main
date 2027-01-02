# @spinajs/util

For editing this package. Behaviour and API: [docs/util/README.md](../../docs/util/README.md), one page per feature.
Which helper to use in another package: the `shared-helpers` skill.

About 105 packages depend on this one, `@spinajs/di` among them. Many store, hash or sign what a helper returns.

## Test

From `packages/util`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.
Without `--no-config` the `spec` glob in `.mocharc.json` is added to the file and the whole suite runs.
Suite: `npm test`.

## Invariants

- **Imports:** `@spinajs/exceptions`, `luxon` and Node built-ins only. `@spinajs/di` imports this
  package, so nothing here can use DI, configuration or a log: take the value, clock or callback as an argument.
- **Three entry points.** Nothing outside `src/crypto/` imports `node:crypto` or `./crypto`; `test/crypto.test.ts` fails
  otherwise. `src/compile-cache.ts` imports nothing from the package, because the CLI launcher loads it before
  everything else.
- **No entry point is browser-safe.** The root loads `node:net`, `node:path` and `node:url`. Browser code keeps its own
  small helper.
- **`src/index.ts` re-exports with `export *`**, so an `export` in a listed module is public API. `src/crypto/index.ts`
  exports by name. Internal helpers go in a file the index does not list, as `brand.ts`.
- **`isPromise` stays `instanceof Promise`.** An ORM query builder has a `then` that runs the query; `isThenable` is the
  duck-typed check.
- **`replacer` in `json.ts` is a `function` that reads `this`.** `JSON.stringify` calls `toJSON` of a `Date` first, so
  only the holder still has the `Date`. An arrow function or a wrapper that drops `this` turns dates into strings.
- **`systemTaskOf` reads an own property**, never an inherited one: a subclass of a system task is not one by itself.
  The mark is a `Symbol.for` key, so that a second copy of the package still reads it.

## Where a change reaches further

- **Never change what an existing function returns for the same input** when its result can be stored. Rows, tokens and
  seals written earlier stop matching. Add a new function instead. Users:
  - `sha256`, `hmacSha256`: session keys (`authn-session/src/issuer.ts`), tokens (`authn-token/src/generator.ts`),
    idempotency keys (`idempotency/src/key.ts`), audit seals (`audit/src/seal.ts`), migration checksums
    (`orm/src/migration-service.ts`);
  - `replacer`, `reviver`: the `{ dataType, value }` tags in stored sessions (`authn-session/src/session-codec.ts`);
  - `signWebhook`: verified by receivers outside this repository;
  - `CipherKeyRing`: the text format, the key id and the context bytes are stored in applications' tables.
- **`scheduler` and `authz-ir` keep their own `stableStringify`** (`scheduler/src/registry/definitions.ts`,
  `authz-ir/src/canonical.ts`), because their hashes are stored. Do not replace those copies with the one here.
- **The compiler reads `@SystemTask('<reason>')` by name and as a literal** in
  `packages/compiler/src/extractors/authz.ts`; a rename or a new argument shape needs a change there. `cli`, `queue` and
  `scheduler` re-export the decorator.
