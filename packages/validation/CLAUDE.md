# @spinajs/validation

For editing this package. Behaviour and API: [docs/validation/README.md](../../docs/validation/README.md), one page per
feature. 18 packages depend on it, and `http` sends its errors to clients.

## Test

From `packages/validation`, one file or one test:
`npx mocha --no-config -n loader=ts-node/esm test/<file>.test.ts --grep "<name>" --bail`.

Keep `--no-config`: `.mocharc.json` names the whole `test/` glob, and mocha adds a file argument to it.

## Invariants

- **There are four kinds of Ajv instance.** `DataValidator` has the coercing `Validator`, a lazy `StrictValidator` and one
  for schemas made at run time, replaced after 2000 because Ajv frees no compiled schema. `ManifestValidator`
  (`manifest-source.ts`) builds its own for route arguments. Add a format in `addSpinajsFormats()` and a keyword in
  `addSafeKeywords()`, which all of them call. Call `addKeywordPluginsOnUse()` last.
- **An error never carries the request value.** Errors go into http answers and logs. Every path out of the package goes
  through `sanitizeError()`; a keyword whose `params` or message can hold data belongs in `VALUE_BEARING_KEYWORDS`.
  `$data` and `verbose` stay on, whatever the configuration says: the sanitiser and the shipped schemas need them.
- **Strict ids are a security switch.** Schemas with an `$id` prefix from `validation.strict.idPrefixes` (`authn.`,
  `authz.`) are checked without coercion.
- **`type`, `const`, `enum`, `uniqueItems` and `uniqueItemProperties` are replacements** in `keywords.ts`: Ajv's own
  accept a coerced `-Infinity` and throw on hostile objects. `assertStockShape()` stops the boot when an Ajv upgrade
  changes the rules they replace.
- **Missing data and an unknown schema id fail.** Never turn them into "nothing to check".
- **Standard Schemas (zod and others) are recognised by shape** (`~standard`) and before the class branch, since a
  schema can be callable. They are only checked: the transformed output is not returned.
- **`REGISTERED_SCHEMAS` in `decorators.ts` is module state on purpose:** `@Schema` runs at import, so the map must
  survive `DI.clearRegistry()`.

## Where a change reaches further

- `ValidationFailed.parameter` is the `errors` member of http's 400 answer; `packages/http` adds `in` and `name` to it.
- `SchemaProvider` feeds the API documents of `http-swagger`; `orm` registers its own provider for models.
- `packages/configuration` validates configuration with an Ajv instance of its own.
- A new option goes into `src/config/validation.ts` and `src/schemas/validation.ts`; a default given in both is equal.
