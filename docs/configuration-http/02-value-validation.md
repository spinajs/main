# Value validation

Every `Value` and `Default` written through this package is validated against a JSON schema built from the entry: a base schema for its `Type`, the bounds and allowed values of its `Meta`, and the schema registered under its slug. The same check guards `PATCH /configuration/:slug` and the stored name of [`ConfigFileUploads`](05-file-uploads.md).

It validates only. Converting the value into its stored string form is the job of `DbConfigValueConverter` in `@spinajs/configuration-db-source`.

## How it works

1. The caller (the controller, `ConfigFileUploads`, or your own code) injects `ConfigEntryValidator` and calls `check(entry, field, value)`, with `field` `'Value'` or `'Default'`.
2. `DataValidator.hasSchema(entry.Slug)` checks for a schema registered under the slug. A throw here becomes `SchemaCompileError`.
3. `valueSchema(entry.Type, entry.Meta, schemaRef)` builds the schema:
   - copies `VALUE_SCHEMAS[Type]`;
   - applies `Meta` to the leaf: the `items` schema for array types, the schema itself otherwise;
   - wraps it as `{ allOf: [typeSchema, { $ref: slug }] }` when a slug schema exists.
4. `DataValidator.tryValidate()` validates `{ [field]: value }` against `{ type: 'object', properties: { [field]: schema }, required: [field] }`, with `{ coerceTypes: false }`. Wrapping keeps a bare `null` or scalar from being read as a schema. Without coercion a value passes only as it was sent, so `"0x15"` on a `number` entry fails `type`, and `null` passes a slug schema property `anyOf: [{ type: 'integer' }, { type: 'null' }]` and is stored as `null`.
5. `formatValidationErrors(field, errors)` joins the errors into one message. `check()` returns it, or `null` when the value is valid.

### Base schema per `Type`: `VALUE_SCHEMAS`

| `Type` | Schema | Accepted JSON value |
| --- | --- | --- |
| `string`, `file`, `oneOf` | `{ type: 'string' }` | `"text"` |
| `manyOf` | `{ type: 'array', uniqueItems: true, items: { type: 'string' } }` | `["a", "c"]` |
| `number` | `{ type: 'integer' }` | `50` |
| `float`, `range` | `{ type: 'number' }` | `0.75` |
| `boolean` | `anyOf` boolean, or string `'0' \| '1' \| 'true' \| 'false'` | `true`, `"1"` |
| `date` | `{ type: 'string', format: 'date' }` | `"2021-06-15"` |
| `time` | `{ type: 'string', format: 'time' }` | `"08:30:00"` |
| `datetime` | `{ type: 'string', format: 'date-time' }` | `"2021-06-15T08:30:00Z"` |
| `date-range`, `time-range`, `datetime-range` | array of the matching format | `["2021-01-01", "2021-06-01"]` |
| `json` | `{}` | anything |

### `Meta` keys applied to the leaf

| `Meta` key | Schema keyword | Applies to |
| --- | --- | --- |
| `oneOf` | `enum` | the string |
| `manyOf` | `enum` | each item |
| `min` | `minimum` | the number, or each item |
| `max` | `maximum` | the number, or each item |
| `minDate` | `formatMinimum` | the date / time string, or each item |
| `maxDate` | `formatMaximum` | the date / time string, or each item |

`Meta.file` is not part of the value schema; it drives [file uploads](05-file-uploads.md).

### Error messages

`formatValidationErrors()` builds one entry per error, `<field><path> <message>`, removes duplicates and joins them with `; `:

- `field` is `Value` or `Default`; `path` is the part of the ajv `instancePath` below the field, such as `/perPage`.
- `message` names the broken constraint in ajv's English wording: `Value must be <= 100`, `Value/perPage must be >= 1`, `Value must be integer`, `Value must be equal to one of the allowed values`, `Value must match format "date"`. With `validation.messages: false` ajv sends no text, and `constraintMessage()` writes the same text from the error's params for `type`, `required`, `enum`, `const`, the number limits (`minimum`, `maximum` and the exclusive ones), `multipleOf`, the length, item and property counts, `uniqueItems`, `pattern`, `format` and its limits, `additionalProperties`, `anyOf`, `oneOf`, `not` and `if`. Any other rule, a custom keyword or a core one such as `contains`, `dependentRequired` or `propertyNames`, reads `must pass "<keyword>" keyword validation` unless ajv sent a message.
- No errors at all give `invalid value for <field>`.

The route answers both with `ConfigurationUpdateRefused`, a `400` problem document `{ type, title: "Configuration Update Refused", status: 400, detail, instance, code }` whose `detail` is the message: `configuration.invalid_value` for a refused value, `configuration.invalid_body` for a body that breaks the `UpdateConfigDto` schema, in the same wording, named after the body field: `Value is required`, `Watch must be boolean`.

## Configuration

This feature reads the `@spinajs/validation` options of `DataValidator`. They change what is stored:

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `validation.useDefaults` | `boolean` | `true` | `true`, `false` | Writes schema defaults into object and array values before they are stored, so they are fixed at write time. |
| `validation.coerceTypes` | `boolean` | `true` | `true`, `false` | Not used here: entry values are always validated without coercion, so `"50"` on a `number` entry answers `400` either way. |
| `validation.removeAdditional` | `boolean` | `false` | `true`, `false` | Strips unknown properties of object values instead of rejecting them. |
| `validation.allErrors` | `boolean` | `true` | `true`, `false` | Reports every error, joined into one message. |
| `validation.messages` | `boolean` | `false` | `true`, `false` | Not needed for the keywords listed under [Error messages](#error-messages): the 400 message names them either way. With `true`, any other rule's own ajv message replaces `must pass "<keyword>" keyword validation`. |

```ts
export default {
  validation: { removeAdditional: false },
};
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| `DataValidator` | `DataValidator`, singleton, resolved with `@Autoinject()` by `ConfigEntryValidator` | `DataValidator` of `@spinajs/validation` | None shipped | Add a slug schema ([Value schemas](03-value-schemas.md)) rather than replacing the validator. |
| `ConfigEntryValidator` | `ConfigEntryValidator` (`@Injectable()`), singleton, resolved with `@Autoinject()` by `ConfigurationController` and `ConfigFileUploads` | `ConfigEntryValidator` | None shipped | Inject it into your own routes and call `check()`. |
| `valueSchema()` / `VALUE_SCHEMAS` | Exported function and constant | — | — | Read them to render a form or to document an entry; `valueSchema()` returns a fresh copy. |
| `SchemaCompileError` | Exported class, `CodedHttpException` with status `500` and code `configuration.invalid_schema` | — | — | Do not catch it: the HTTP error handler logs it and answers a problem document. Outside a request read the ajv message from `cause`. |

### Custom routes over the validation helpers

A project that needs another endpoint, for example a "check before save" button in an admin panel, injects `ConfigEntryValidator` and gets the same answer `PATCH` would give. Load the entry the way the controller does: as `SYSTEM`, then a row check for the caller.

```ts sample
import { BaseController, BasePath, Body, Ok, Param, Post } from '@spinajs/http';
import { Access, CurrentPrincipal } from '@spinajs/authz-http';
import { SYSTEM, authz } from '@spinajs/authz';
import type { Principal } from '@spinajs/authz';
import { Autoinject } from '@spinajs/di';
import { ResourceNotFound } from '@spinajs/exceptions';
import { DbConfig, SHARED_SCOPE } from '@spinajs/configuration-db-source';
import { ConfigEntryValidator, UpdateConfigDto } from '@spinajs/configuration-http';

/** POST /configuration-check/:slug answers whether a PATCH with the same body would pass validation. */
@BasePath('configuration-check')
export class ConfigurationCheckController extends BaseController {
  @Autoinject()
  protected EntryValidator!: ConfigEntryValidator;

  @Post(':slug')
  @Access('configuration:update')
  public async check(@CurrentPrincipal() caller: Principal, @Param() slug: string, @Body() data: UpdateConfigDto) {
    const service = authz();
    const entry = await service.runAs(SYSTEM, 'configuration-check:load', async () => DbConfig.where('Slug', slug).where('Scope', SHARED_SCOPE).first());
    if (!entry || !(await service.can(caller, 'configuration:update', { type: 'configuration', id: String(entry.Id) }, entry))) {
      throw new ResourceNotFound(`configuration entry ${slug} not found`);
    }

    const message =
      this.EntryValidator.check(entry, 'Value', data.Value) ?? (data.Default !== undefined ? this.EntryValidator.check(entry, 'Default', data.Default) : null);
    return new Ok({ valid: message === null, message });
  }
}
```

## Important behaviour

- The slug schema always applies to the whole value; `Meta` constraints apply to the leaf.
- The schema describes the JSON value as sent to the API, not the typed runtime value: a `date` is a string, never a luxon `DateTime`.
- The value must already have the JSON type of the entry: a JSON number for `number`, `float` and `range`. `"10"`, `"1e1"`, `true` or `null` on a `number` entry answer `400`, so the stored form a `GET` returns for a number (`"50"`) is not accepted back as is. A `boolean` entry takes a JSON boolean or one of the strings `"true"`, `"false"`, `"1"`, `"0"`, so the `"true"` / `"false"` a `GET` returns can be sent back; `1` or `null` answer `400`.
- The client never gets the ajv detail of a `SchemaCompileError`: `PATCH`, `ConfigFileUploads` and your own routes answer `500` with `configuration schema '<slug>' is invalid`, and the ajv message is in `cause`, which the HTTP error handler logs in the stack of the entry, under `Caused by:`. The default [log layout](../log/03-layouts.md) prints only the message, so it shows which schema is broken but not why; put `${error:stack}` in `logger.targets[].layout` to see the reason. A `catch` in your own route that logs `message` loses that detail; delete it.
- An entry without a slug schema is validated by `Type` and `Meta` only.
- `structuredClone` copies the base schema on every call, so changing the returned schema never affects `VALUE_SCHEMAS`.

## Best practices

- Put bounds that never change in `exposeOptions.meta` (`min`, `max`, `oneOf`); put structural rules for `json` values in a slug schema.
- Compare a `manyOf` value with `Meta.manyOf`, not with a hand-written `enum` in a slug schema: the type schema already adds it per item.

## Patterns and antipatterns

```ts
// Don't: validate against the bare type schema; it skips the slug schema the admin registered.
const [ok] = validator.tryValidate(valueSchema(entry.Type, entry.Meta), { Value: value });

// Do: ConfigEntryValidator resolves the slug schema and wraps the value.
const message = this.EntryValidator.check(entry, 'Value', value);
```

## Examples

### Show the rules of an entry in a settings form

```ts sample
import { valueSchema } from '@spinajs/configuration-http';

// Built for a `manyOf` entry: the allowed values land on the items.
const schema = valueSchema('manyOf', { manyOf: ['pdf', 'xlsx', 'csv'] });
// { type: 'array', uniqueItems: true, items: { type: 'string', enum: ['pdf', 'xlsx', 'csv'] } }

const withSlugSchema = valueSchema('number', { min: 1, max: 100 }, 'app.maxUsers');
// { allOf: [{ type: 'integer', minimum: 1, maximum: 100 }, { $ref: 'app.maxUsers' }] }

export { schema, withSlugSchema };
```

## Related

- [Value schemas](03-value-schemas.md): register the schema `ConfigEntryValidator` picks up.
- [Configuration API](01-configuration-api.md): where the check runs on `PATCH`.
- [`@spinajs/validation`](../validation/README.md): `DataValidator`, its options and schema sources.
