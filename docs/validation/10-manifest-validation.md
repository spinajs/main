# Validation from the manifest

`ManifestValidator` checks data against the schemas `spinajs build` derived from your TypeScript types. `@spinajs/http` uses it for route arguments and `@spinajs/http-socket` for `@Payload` arguments that have no explicit schema. Use it directly when you write another transport over the same types; in a service, call [`DataValidator`](01-validating-data.md).

It runs only with an effective manifest: `system.manifest.mode` `prefer` or `require`; see [runtime modes](../manifest/README.md#runtime-modes).

## How it works

1. `manifestValidatorOf(manifest)` returns the one `ManifestValidator` of that manifest object, built on first call.
2. The constructor calls `prepareManifestSchemas(manifest, unenforceable)`, which turns the schemas of `manifest.schemas` into what Ajv validates with:
   - each gets the absolute id `manifestSchemaKey(id)` (`https://manifest.spinajs.invalid/<id>`), and the `$ref`s between them follow;
   - `x-*` keywords are dropped;
   - an `x-explicit: 'partial'` schema accepts anything: the compiler could not read the `@Schema` of that class, which checks the class on its own;
   - an intersection (`A & B`) of closed objects becomes one closed object over the properties of both; with an open member it stays open.
3. `validator(id, options)` compiles the schema, once per option set, and returns a `ManifestDataValidator`: `(data: unknown) => void`.
4. Calling it returns nothing for valid data and throws [`ValidationFailed`](07-validation-errors.md) otherwise.

### `ManifestValidationOptions`

| Option | Type | Meaning |
| --- | --- | --- |
| `coerce` | `boolean` | Convert values to the schema types, as `coerceTypes: 'array'` does, writing into the data. For values that arrive as text: query, path, header, cookie. Never set it for a JSON body. |
| `openRoot` | `boolean`, optional | Accept root properties the schema does not declare. For a whole query or header object, which also holds the keys of other arguments. |

## API

| Export | Meaning |
| --- | --- |
| `manifestValidatorOf(manifest)` | The shared `ManifestValidator` of a manifest. Prefer it to `new ManifestValidator(manifest)`, which compiles everything again. |
| `ManifestValidator.validator(id, options)` | The validator of one schema. Throws `Error` when the schema cannot be used; see [Schemas it refuses](#schemas-it-refuses). |
| `ManifestValidator.closedRootProperties(id)` | The property names of a root that accepts no others, or `undefined` for an open, union, partial or `$ref` root. |
| `manifestSchemaKey(id)` | The key a manifest schema is registered under, here and in `DataValidator`. |
| `prepareManifestSchemas(manifest, unenforceable?)` | The prepared schemas, for your own Ajv instance. Fills the `unenforceable` map with id and reason of each schema it leaves out. |
| `UnenforceableSchema` | The error class behind that reason, with `schemaId`. Thrown and caught inside the preparation; you see it only as the text in the map. |

## Schemas it refuses

One bad schema does not affect the others: `validator()` throws only for the bad one and for those that reference it.

| Case | Message of `validator()` |
| --- | --- |
| Not in the manifest | `schema <id> is not in the manifest` |
| Not a valid JSON Schema, or a `$schema` other than draft-07, such as 2020-12 | `schema <id> is not a valid JSON Schema` |
| References such a schema | `schema <id> references <other id>, which is not a valid JSON Schema` |
| References an id the manifest lacks | `schema <id> has an unresolved $ref <other id>` |
| Names a property `__proto__`, at any depth, in `properties`, `required`, `dependencies`, `anyRequired`, `oneRequired`, `prohibited` or a `deepRequired` pointer | `schema <id> declares a property named __proto__, which cannot be validated: Ajv skips that name` |
| References such a schema | `schema <id> references <other id>, which declares a property named __proto__ that cannot be validated` |

## Differences from `DataValidator`

| | `DataValidator` | `ManifestValidator` |
| --- | --- | --- |
| Options | The `validation` key | Fixed; the key has no effect |
| Coercion | `validation.coerceTypes`, off for strict ids | Per call, `coerce` |
| Defaults, removal of unknown properties | By option | Never |
| Unknown format | Throws (Ajv strict mode) | Accepted, with a console warning |
| Your formats and keywords | From a [subclass](08-customizing-the-validator.md) | Not seen |

The rest is the same: `$data`, the `ajv-keywords` keywords, `$merge` and `$patch`, the `decimal` format, the refusal of [non-finite numbers](01-validating-data.md#important-behaviour) and the `maxDepth` error.

## Examples

### Check a queue message against its interface

```ts sample
import { effectiveManifestOf } from '@spinajs/configuration';
import { Autoinject, Container, Injectable, type IContainer } from '@spinajs/di';
import { manifestValidatorOf } from '@spinajs/validation';

/** Validates decoded JSON against a type of the application, by its schema id in the manifest. */
@Injectable()
export class MessageChecks {
  @Autoinject(Container)
  protected Container!: IContainer;

  /** Throws ValidationFailed for a message that does not match, and Error for an unknown schema id. */
  public check(schemaId: string, message: unknown): void {
    const manifest = effectiveManifestOf(this.Container)?.manifest;
    if (!manifest) {
      throw new Error('message checks need system.manifest.mode "prefer" or "require" and a built manifest');
    }
    manifestValidatorOf(manifest).validator(schemaId, { coerce: false })(message);
  }
}
```

## Related

- [DTO constraints with JSDoc tags](09-dto-constraints-jsdoc.md): adding limits to a derived schema.
- [Validation from the manifest in `@spinajs/http`](../http/04-route-arguments.md#validation-from-the-manifest): which arguments are checked, and how.
- [Server-enforced contracts](../http-socket/02-controllers.md#server-enforced-contracts): the socket side.
- [Schema sources](05-schema-sources.md#manifestschemasource-the-manifests-schemas): the same schemas in `DataValidator`.
