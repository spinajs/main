# The `@Schema` decorator

`@Schema` attaches a JSON schema to a class, usually a DTO. `DataValidator` then validates instances without naming a schema, `@spinajs/http` validates route arguments of that type, and `DtoSchemaProvider` resolves the schema by class name for OpenAPI.

## How it works

1. `@Schema(schema)` runs once, when the module that declares the class is imported.
2. It stores `schema` as metadata under `SCHEMA_SYMBOL` on `target.prototype`.
3. It builds the registered form: the object itself, or `{ $ref: schema }` when `schema` is a string id. A [Standard Schema](#standard-schema) stops here: it is class metadata only.
4. It stores the registered form twice, keyed by `target.name`:
   - in a module-level map read by `getRegisteredSchema(name)`, which survives `DI.clearRegistry()`;
   - in the DI value map `'__schemas__'` with `DI.register(registered).asMapValue('__schemas__', target.name)`.
5. Consumers read it back:
   - `DataValidator.tryValidate(instance)` and `validate(instance)` read the metadata through the prototype chain;
   - `DataValidator.extractSchema(classOrInstance)` reads it from a constructor or an instance;
   - `DtoSchemaProvider.getSchema(name)` reads `'__schemas__'` first, then `getRegisteredSchema(name)`, and resolves a `$ref` through `DataValidator.getSchema()`;
   - `@spinajs/http-swagger` and `@spinajs/orm-http` read `SCHEMA_SYMBOL` directly; `schemaOfClass(type)` does it for you.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@Schema(schema: object \| string \| StandardSchemaV1)` | class | A JSON schema object, the `$id` of a registered schema, or a [Standard Schema](#standard-schema) | Stores the schema as class metadata and, except a Standard Schema, registers it under the class name |

## Exports

| Export | Type | Meaning |
| --- | --- | --- |
| `Schema(schema)` | class decorator factory | See above. |
| `SCHEMA_SYMBOL` | `symbol` | The metadata key. Read it with `Reflect.getMetadata(SCHEMA_SYMBOL, ctor.prototype)`. It is not the ORM's `SCHEMA_SYMBOL` (`Symbol.for('ORM_SCHEMA_SYMBOL')`). |
| `getRegisteredSchema(typeName)` | `(string) => object \| undefined` | The registered form for a class name: the schema object, or `{ $ref }` for the string form. |
| `schemaOfClass(type)` | `(unknown) => unknown` | What `@Schema` was given on that class (or a base class): JSON schema, id string or Standard Schema. `undefined` for an undecorated class and for anything that is not a class, an instance included. Needs no `DataValidator`; use it to ask "does this class have an explicit schema". |
| `SCHEMAS` | `Token<Map<string, Record<string, unknown>>>` | The typed token of the `'__schemas__'` map: `DI.get(SCHEMAS)?.get('InvoiceDto')`. |

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Named schema map | Value map `'__schemas__'` (`Map<string, object>`) in the root container registry | Filled by `@Schema` | Entries registered by hand, eg. `IUserMetadataEntry` in `@spinajs/users-http` | `DI.register(schema).asMapValue('__schemas__', name)`; see [Schema providers](06-schema-providers.md#a-named-schema-without-a-class) |

`@Schema` is a plain function, not a service. To derive schemas another way (from ORM columns, from a remote registry), add a [`SchemaProvider`](06-schema-providers.md) instead of changing the decorator.

## Important behaviour

- **The string form is a reference, resolved late.** `@Schema('http://app/product.schema.json')` stores the id. Validation and `DtoSchemaProvider` resolve it from the schemas `DataValidator` holds at that moment. With an id nobody registered, validating against the class throws `Error: no schema with key or ref "<id>"`, also from `tryValidate()`, and `DtoSchemaProvider` returns `undefined`.
- **Class names are global keys.** Two `@Schema` classes with the same name overwrite each other in `'__schemas__'` and in `getRegisteredSchema()`; the one imported last wins. Validation of instances is not affected: it reads the metadata of each class.
- **Subclasses inherit the schema.** The metadata is on the prototype, so an undecorated subclass validates against its parent's schema. Decorate the subclass to give it its own; it is then also registered under its own name.
- **`DI.clearRegistry()` drops `'__schemas__'`, not the decorator's own map.** `DtoSchemaProvider` falls back to `getRegisteredSchema()`, so DTOs keep resolving after a registry reset.
- **The schema object is shared.** The same object is the metadata, the map entry and what Ajv compiles. Do not mutate it after declaration.

## Best practices

- Give each DTO a distinct class name; OpenAPI component names and the `'__schemas__'` keys come from it.
- Use the string form when the same schema is also loaded from a file or used by non-class code; use the object form for schemas that belong to one DTO.
- Declare property types on the class (`public email!: string;`) so the code that reads the instance agrees with the schema.

## Patterns and antipatterns

```ts
// Don't: with one argument the class is the data, and a function is never `type: 'object'`
validator.validate(CreateInvoiceDto); // ValidationFailed, whatever the body holds

// Do: validate an instance, or pass the class and the data
validator.validate(new CreateInvoiceDto(body));
validator.validate(CreateInvoiceDto, body);
```

## Examples

### A DTO with an inline schema

```ts sample
import { DI } from '@spinajs/di';
import { DataValidator, Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    customerId: { type: 'integer', minimum: 1 },
    lines: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        properties: {
          sku: { type: 'string', pattern: '^[A-Z]{3}-[0-9]{4}$' },
          quantity: { type: 'integer', minimum: 1 },
        },
        required: ['sku', 'quantity'],
      },
    },
  },
  required: ['customerId', 'lines'],
})
export class CreateInvoiceDto {
  public customerId!: number;
  public lines!: { sku: string; quantity: number }[];

  constructor(data: Partial<CreateInvoiceDto>) {
    Object.assign(this, data);
  }
}

export async function checkInvoice(body: Partial<CreateInvoiceDto>) {
  const validator = await DI.resolve(DataValidator);
  const [isValid, errors] = validator.tryValidate(new CreateInvoiceDto(body));
  return isValid ? [] : errors ?? [];
}
```

### A DTO that references a shared schema

```ts sample
import { DI } from '@spinajs/di';
import { DataValidator, Schema, getRegisteredSchema } from '@spinajs/validation';

// The schema is loaded from system.dirs.schemas or added with addSchema() under this $id.
@Schema('http://app/address.schema.json')
export class AddressDto {
  public street!: string;
  public city!: string;
  public postalCode!: string;
}

export async function describeAddress() {
  const validator = await DI.resolve(DataValidator);

  // { $ref: 'http://app/address.schema.json' }
  const registered = getRegisteredSchema('AddressDto');

  // the schema object itself, or undefined when no source registered the id
  const schema = validator.getSchema('http://app/address.schema.json');

  return { registered, schema };
}
```

## Standard Schema

`@Schema` also accepts a [Standard Schema](https://standardschema.dev) v1 object, such as `z.object(...)` from zod 4, `v.object(...)` from valibot, or an ArkType type. `@spinajs/validation` does not depend on any schema library: it detects the `~standard` member and calls `~standard.validate(data)`.

```ts
import { z } from 'zod';

@Schema(z.object({ name: z.string() }))
export class CreateUserDto {
  public name: string;
}
```

- Issues become Ajv-shaped errors (`keyword: 'standardSchema'`, a JSON pointer `instancePath`, the issue message), so `ValidationFailed` and the problem+json body keep their shape.
- `validate` and `tryValidate` are synchronous: a validator that returns a promise (any thenable) makes them throw `InvalidOperation`. Use `await validator.validateAsync(schema, data)` from asynchronous code; the http route-argument hydration does, so async refinements work on request bodies and parameters. A validator that throws yields a generic error without its message.
- A callable Standard Schema (ArkType) is accepted wherever a schema is.
- Issue messages that contain any string or number of the validated input (a library echoing `received hunter2`) are replaced by `Invalid value`, so the errors and the problem+json body never repeat the offending value. Other messages and the `instancePath` are kept.
- Validate only: the output of the schema (transforms, defaults, coercion such as `z.coerce.number()`, stripped keys) is not applied; the handler receives the raw input.
- The class is not added to the `'__schemas__'` map, so `getRegisteredSchema` returns `undefined` for it.
- For the manifest and OpenAPI, the compiler never runs the schema. For zod 4 export a literal JSON Schema next to the class, as in the example below. Otherwise it reports `SCH004` and publishes the schema derived from the class, marked `x-explicit: 'partial'`. See the [compiler diagnostics](../compiler/README.md).

### Standard Schema helpers

For code that handles schemas itself, such as another transport or a schema tool:

| Export | Meaning |
| --- | --- |
| `StandardSchemaV1<Input, Output>`, `StandardResult<Output>`, `StandardIssue` | The interface, its validation result (`{ value }` or `{ issues }`) and one issue (`message`, `path`). Structural copies of the published interface. |
| `isStandardSchema(value)` | Whether an object or function has a `~standard.validate`. |
| `toValidationErrors(issues, input?)` | The issues as `IValidationError[]`. Pass the validated `input`: without it a message that quotes a value is kept. |
| `standardOutcome(result, input)` | A result as the `[isValid, errors]` pair of `tryValidate()`. |

`DataValidator` uses them for you; call `validateAsync()` unless you have no validator at hand.

### zod 4 with a JSON Schema for the manifest

The compiler reads a literal named `<ClassName>JsonSchema`, exported from the module that declares the class, when the `@Schema` argument comes from zod 4 or later (including the `zod/v4` subpath of zod 3.25):

```ts
import { z } from 'zod';
import { Schema } from '@spinajs/validation';

@Schema(z.strictObject({ name: z.string() }))
export class CreateUserDto {
  public name: string;
}

// Read by `spinajs build`; it must be a literal, not a call such as `z.toJSONSchema(...)`.
export const CreateUserDtoJsonSchema = {
  type: 'object',
  properties: { name: { type: 'string' } },
  required: ['name'],
  additionalProperties: false,
};
```

The manifest then holds that schema for `CreateUserDto`, and the schema derived from the class is kept next to it as `x-derived`. These cases are covered by the compiler's tests (`packages/compiler/test/schema/explicit.test.ts`):

| `@Schema` argument | Result |
| --- | --- |
| zod 4 and an exported literal `<Class>JsonSchema` | The literal is the schema; no diagnostic |
| zod 4 and no such export | `SCH004`; the derived schema, marked `x-explicit: 'partial'`, which is documentation only |
| `<Class>JsonSchema` exported as a `let` or `var` (it may be reassigned) | `SCH004`, as without the export |
| `<Class>JsonSchema` is not a literal (a call) | `SCH006`; the derived schema, marked partial |
| zod 3, including the default import of zod 3.25 | `SCH004`, even when a JSON Schema is exported |
| Any other library (valibot, ArkType, a hand-written Standard Schema) | `SCH004` naming the vendor; the derived schema, marked partial |

At runtime every Standard Schema library goes through the same `~standard.validate` call; only the manifest side differs. A schema marked `x-explicit: 'partial'` is not enforced for socket contracts ([Server-enforced contracts](../http-socket/02-controllers.md#server-enforced-contracts)).

## Related

- [Schema providers](06-schema-providers.md): `DtoSchemaProvider` reads what this decorator registers.
- [Route arguments](../http/04-route-arguments.md#validation-and-conversion): a `@Schema` class as a route argument type.
- [DTO relations](../orm-http/04-dto-relations.md): `@spinajs/orm-http` reads `SCHEMA_SYMBOL` from DTOs.
- [Values and value maps](../di/09-values-and-value-maps.md): how `asMapValue` stores `'__schemas__'`.
