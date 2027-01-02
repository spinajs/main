# Customizing the validator

`DataValidator` is a replaceable singleton. Register a subclass as `DataValidator` to add Ajv formats, keywords or vocabularies, to observe schema registrations, or to wrap `validate()`; every consumer that resolves `DataValidator` by type then gets your class.

## How it works

1. `DataValidator` is decorated `@Singleton()` and extends `AsyncService`. It is not registered under another token: consumers resolve the class itself (`@Autoinject() Validator: DataValidator`, `DI.resolve(DataValidator)`).
2. `DI.register(MyValidator).as(DataValidator)` adds a registration under the `DataValidator` key. A resolve of `DataValidator` builds the last class registered there, once, and caches it.
3. The container sets the `@Config('validation')`, `@Autoinject(SchemaSource)`, `@Logger('validation')` and `@Autoinject()` properties, then awaits `resolve()`.
4. `super.resolve()` builds the protected `Validator` with `createAjv()` and loads the [schema sources](05-schema-sources.md) into it. `StrictValidator`, with `coerceTypes: false` for [strict schema ids](02-validator-options.md#strict-schema-ids) and `{ coerceTypes: false }` calls, is built with `createAjv()` on first access and gets every schema added before.
   A third instance, built the same way, holds the schemas of [`tryValidateRuntimeSchema()`](04-runtime-schemas.md#tryvalidateruntimeschemaschema-data-validate-without-registering), and is replaced after 2000 of them and by `removeSchema()`.
5. Add formats and keywords by overriding `createAjv()`: every instance gets them, before any schema is added.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `DataValidator` | Class `DataValidator`; `@Singleton()`; `AsyncService`, so `DI.resolve(DataValidator)` returns a `Promise` | `DataValidator` | None shipped | `DI.register(Subclass).as(DataValidator)` before the first resolve. Anything not resolved by type (`new DataValidator()`) is not affected |

### Members meant for subclasses

| Member | Visibility | Use |
| --- | --- | --- |
| `resolve()` | public | Startup. Call `super.resolve()` first when you override it. |
| `Validator` | protected, `any` | The Ajv 8 instance: `addFormat()`, `addKeyword()`, `addVocabulary()`, `addMetaSchema()`. |
| `StrictValidator` | protected | The second Ajv 8 instance, with `coerceTypes: false`, for [strict schema ids](02-validator-options.md#strict-schema-ids) and `tryValidate(schema, data, { coerceTypes: false })` calls. A getter that builds it on first access, so an app that never validates a strict id and never passes that option never builds it; `@spinajs/configuration-http` passes it on every `PATCH`. Add every format and keyword to it too, preferably in `createAjv()`. |
| `createAjv(options)` | protected | Builds one Ajv instance with the three plugins, the finite-number `type` check and the throw-safe `const`, `enum`, `uniqueItems` and `uniqueItemProperties`, each at Ajv's own rule position; `resolve()` calls it for `Validator`, the first access of `StrictValidator` for that one, and each new instance for runtime schemas. It throws when the installed Ajv no longer has the rule shape these replacements rely on. Override it to add a format or keyword to all at once, and start from `super.createAjv(options)`: an instance built without it accepts a coerced `'-Infinity'` and throws on `{ "valueOf": 1 }`. The walk that refuses any other non-finite number runs in `tryValidate()` / `validate()`, after a successful validation; raw `Validator.errors` carry a `params.nonFinite` marker until `DataValidator` strips it. |
| `isStrict(schemaOrId)` | public | Whether a schema object or registered id is validated on `StrictValidator`. |
| `Options` | public, read-only | The `validation` config object. `@Config` defines it as a getter: assigning to it throws `TypeError`. Change Ajv options in the config. |
| `Sources` | protected | The `SchemaSource` list, before `super.resolve()` loads it. |
| `Log` | protected | The `validation` logger. |
| `Container` | protected | The container that built the validator. |
| `addSchema()`, `removeSchema()`, `hasSchema()`, `getSchema()` | public | Override to observe, veto or namespace registrations made at runtime. `resolve()` does not call `addSchema()` for the source schemas: filter those in the `SchemaSource`. |
| `validate()`, `tryValidate()`, `tryValidateRuntimeSchema()`, `validateSchema()`, `extractSchema()` | public | Override to wrap validation (metrics, tracing, extra rules). `validate()`, `tryValidate()` and `tryValidateRuntimeSchema()` share a private implementation and do not call each other: wrap all three to see every call. |

### `DataValidator`: custom implementation

Replace the validator when your schemas use formats or keywords Ajv does not ship, for example a tax id or an internal SKU code. Without them, Ajv strict mode throws `unknown format` / `unknown keyword` on the first validation against such a schema.

Register the subclass before anything resolves `DataValidator`: before the first controller, before `@spinajs/configuration-http` routes, before swagger builds. A module imported at application start is the right place.

```ts sample
import { DI } from '@spinajs/di';
import { DataValidator } from '@spinajs/validation';

/** Polish NIP: 10 digits with a weighted checksum. */
function isNip(value: string): boolean {
  const digits = value.replace(/[-\s]/g, '');
  if (!/^\d{10}$/.test(digits)) {
    return false;
  }
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = weights.reduce((acc, w, i) => acc + w * Number(digits[i]), 0);
  return sum % 11 === Number(digits[9]);
}

export class BillingValidator extends DataValidator {
  // Called for every Ajv instance, so strict schema ids and runtime schemas can use the format and keyword too.
  protected createAjv(options: object) {
    const ajv = super.createAjv(options);

    // { "type": "string", "format": "nip" }
    ajv.addFormat('nip', { type: 'string', validate: isNip });

    // { "type": "string", "sku": true }
    ajv.addKeyword({
      keyword: 'sku',
      type: 'string',
      schemaType: 'boolean',
      validate: (enabled: boolean, value: string) => !enabled || /^[A-Z]{3}-[0-9]{4}$/.test(value),
    });

    return ajv;
  }
}

// at application start, before anything resolves DataValidator
DI.register(BillingValidator).as(DataValidator);

export async function checkCustomer(customer: { name: string; nip: string; defaultSku: string }) {
  const validator = await DI.resolve(DataValidator); // a BillingValidator
  validator.validate(
    {
      type: 'object',
      properties: {
        name: { type: 'string', minLength: 1 },
        nip: { type: 'string', format: 'nip' },
        defaultSku: { type: 'string', sku: true },
      },
      required: ['name', 'nip'],
    },
    customer,
  );
}
```

### Wrap validation: count failures per schema

`validate()` does not call `tryValidate()`, so override both to observe the validations of registered and inline schemas. Keep the overload signatures so callers type-check, and forward the call with the same number of arguments: the one-argument form reads the schema from the data's `@Schema`. Forward `options` too: `@spinajs/configuration-http` passes `{ coerceTypes: false }`, and an override that drops it validates those values with coercion.

```ts sample
import { DI } from '@spinajs/di';
import { DataValidator, IValidationError } from '@spinajs/validation';

export class MeteredValidator extends DataValidator {
  public readonly Failures = new Map<string, number>();

  public tryValidate(data: object): [boolean, IValidationError[] | null];
  public tryValidate(schema: object | string, data: object, options?: { coerceTypes?: false }): [boolean, IValidationError[] | null];
  public tryValidate(schemaOrData: object | string, data?: object, options?: { coerceTypes?: false }): [boolean, IValidationError[] | null] {
    const result = arguments.length > 1 ? super.tryValidate(schemaOrData, data!, options) : super.tryValidate(schemaOrData as object);
    if (!result[0]) this.count(schemaOrData);
    return result;
  }

  public validate(data: object): void;
  public validate(schema: object | string, data: object): void;
  public validate(schemaOrData: object | string, data?: object): void {
    try {
      if (arguments.length > 1) super.validate(schemaOrData, data!);
      else super.validate(schemaOrData as object);
    } catch (err) {
      this.count(schemaOrData);
      throw err;
    }
  }

  private count(schemaOrData: object | string): void {
    const key = typeof schemaOrData === 'string' ? schemaOrData : ((schemaOrData as { $id?: string }).$id ?? 'inline');
    this.Failures.set(key, (this.Failures.get(key) ?? 0) + 1);
  }
}

DI.register(MeteredValidator).as(DataValidator);
```

### Your own Ajv instance

Subclassing `DataValidator` is the normal way to extend validation. When a package must compile schemas under other options, as `@spinajs/http-socket` does for socket contracts, give its instance the parts `DataValidator` has:

| Export | Use |
| --- | --- |
| `addSpinajsFormats(ajv)` | Adds the `decimal` format (`DECIMAL_PATTERN`) and returns the instance. Takes anything with `addFormat()` (`FormatHost`). Call it after `ajv-formats`. |
| `addSafeKeywords(ajv)` | Replaces `type`, `const`, `enum` and `uniqueItems` with versions that refuse non-finite numbers and never call a method of the compared value. Call it before you add a schema. |
| `dropNonFiniteDuplicates(errors)` | Removes the internal marker of the finite-number check, and the copy it adds, from `validate.errors`. |
| `nonFiniteErrors(data, all)` | Finds the non-finite numbers no `type` rule saw, after a successful validation. `all: false` stops at the first. |
| [`sanitizeError(error, schema?)`](07-validation-errors.md#sanitizeerror) | Run every error through it before it leaves the server. Construct Ajv with `verbose: true`, so it finds `$data` rules. |

```ts sample
import { Ajv } from 'ajv';
import addFormats from 'ajv-formats';
import { addSafeKeywords, addSpinajsFormats, dropNonFiniteDuplicates, IValidationError, nonFiniteErrors, sanitizeError } from '@spinajs/validation';

const ajv = new Ajv({ allErrors: true, $data: true, verbose: true });
(addFormats as unknown as (instance: Ajv) => void)(ajv);
addSpinajsFormats(ajv);
addSafeKeywords(ajv);

const isPriceMessage = ajv.compile({
  type: 'object',
  properties: { sku: { type: 'string' }, price: { type: 'string', format: 'decimal' } },
  required: ['sku', 'price'],
});

/** The problems of a message read from a partner's feed; empty when it is valid. */
export function priceMessageProblems(message: unknown): IValidationError[] {
  const errors = isPriceMessage(message) ? nonFiniteErrors(message, true) : dropNonFiniteDuplicates((isPriceMessage.errors ?? []) as IValidationError[]);
  return errors.map((error) => sanitizeError(error));
}
```

## Important behaviour

- **Register before the first resolve.** `DataValidator` is cached on its first resolve; a registration after that is ignored by every holder of the cached instance. In tests, `DI.uncache(DataValidator)` forces a rebuild.
- **`DataValidator` resolves asynchronously.** Classes that inject it become async to resolve too; `await` them.
- **Ajv is created inside `resolve()`.** `this.Validator` is `undefined` until `super.resolve()` has started; reading `this.StrictValidator` earlier throws `InvalidOperation`.
- **`StrictValidator` is a getter.** Read it from a subclass; to use another instance, override `createAjv()`, which builds them all. Do not declare it: a `StrictValidator` property declaration fails to compile (TS2610), and a JavaScript class field of that name hides the getter, so the schemas `addSchema()` registers never reach it.
- **Keyword plugins.** `createAjv()` installs `ajv-merge-patch` and `ajv-keywords` when the first schema that names one of their keywords reaches the instance. A keyword with a `validate`, `compile`, `macro` or `code` function, a vocabulary, or a plugin keyword name that your `createAjv()` defines or removes installs them first, so replacing a plugin keyword (`removeKeyword('range')`, then `addKeyword(...)`) or a macro that expands into `uniqueItemProperties` works as with an eager install.
- **More than one instance.** A format or keyword added only to `this.Validator` after `super.resolve()` is missing on the others: a strict-id schema or a runtime schema that uses it throws `unknown format` / `unknown keyword`. Add them in `createAjv()`.
- **Options come from config only.** `Options` is a getter over the `validation` key, so a subclass cannot assign it. `$data: true` and `verbose: true` are applied after it and always win.
- **Manifest-derived schemas do not see your keywords.** `ManifestValidator` builds its own Ajv instances, so a custom format named in a DTO's `@format` tag is not checked there; see [Validation from the manifest](10-manifest-validation.md).
- **Custom keyword errors keep their `params`.** `sanitizeError()` drops verbose fields from them, but redacts `params` only for `$data` rules and for its fixed list of value-bearing keywords. Do not put request values into the `params` or `message` of your own keyword errors.

## Best practices

- Prefer formats (`addFormat`) for single-value checks and keywords (`addKeyword`) for checks with parameters; formats show up in OpenAPI as `format`.
- Keep the subclass free of per-request state: it is one instance for the whole process.
- Give custom keywords a prefix (`acmeSku`) when schemas are shared with other tools, so they do not clash with future standard or `ajv-keywords` keywords.

## Patterns and antipatterns

```ts
// Don't: a second Ajv instance next to DataValidator; schemas, sources and error sanitizing are not shared
const ajv = new Ajv();
ajv.addFormat('nip', isNip);
ajv.validate(schema, data);

// Do: extend the one validator every package resolves
class BillingValidator extends DataValidator {
  protected createAjv(options: object) {
    const ajv = super.createAjv(options);
    ajv.addFormat('nip', { type: 'string', validate: isNip });
    return ajv;
  }
}
DI.register(BillingValidator).as(DataValidator);
```

## Related

- [Validator options](02-validator-options.md): the options `super.resolve()` passes to Ajv.
- [Schema sources](05-schema-sources.md): what `super.resolve()` loads.
- [Registering services](../di/01-registering-services.md): `register().as()` and override rules.
- [Service lifecycle](../di/10-service-lifecycle.md): `AsyncService.resolve()`.
