# Share schemas with `$id`, `$ref` and `$merge`

Register each shared shape once under an `$id`, reference it with `$ref` from other schemas and DTOs, and derive variants (an update body from a create body) with `$merge` instead of copying properties.

## When to use

- An address, a money amount or a contact block appears in several DTOs.
- A create and an update endpoint accept the same fields, but the update makes them optional.
- Schemas should ship with the feature module that owns them, or live as `.json` files a non-TypeScript team edits.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/di`
- Every shared schema needs an `$id`, a URI such as `http://app/address.schema.json`.

## Steps

1. Ship the shared schemas from a `SchemaSource`. Every registered source is loaded once, when `DataValidator` first resolves; importing the module that declares `@Injectable(SchemaSource)` is enough.
2. Reference a shared schema with `{ $ref: '<$id>' }` inside another schema.
3. Point a DTO at a registered schema with the string form `@Schema('<$id>')`.
4. Derive a variant with `$merge`: `source` is the base (a `$ref` works), `with` is a JSON Merge Patch applied to it. Here the update body keeps every rule of the create body but requires nothing.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { DataValidator, ISchema, Schema, SchemaSource } from '@spinajs/validation';

export const ADDRESS_SCHEMA = {
  $id: 'http://app/address.schema.json',
  type: 'object',
  properties: {
    street: { type: 'string', minLength: 1 },
    city: { type: 'string', minLength: 1 },
    postalCode: { type: 'string', pattern: '^[0-9]{2}-[0-9]{3}$' },
  },
  required: ['street', 'city', 'postalCode'],
};

export const CUSTOMER_CREATE_SCHEMA = {
  $id: 'http://app/customer.create.schema.json',
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1 },
    email: { type: 'string', format: 'email' },
    billingAddress: { $ref: 'http://app/address.schema.json' },
    shippingAddress: { $ref: 'http://app/address.schema.json' },
  },
  required: ['name', 'email', 'billingAddress'],
};

export const CUSTOMER_UPDATE_SCHEMA = {
  $id: 'http://app/customer.update.schema.json',
  $merge: {
    source: { $ref: 'http://app/customer.create.schema.json' },
    with: { required: [] },
  },
};

@Injectable(SchemaSource)
export class CustomerSchemas extends SchemaSource {
  public async Load(): Promise<ISchema[]> {
    return [ADDRESS_SCHEMA, CUSTOMER_CREATE_SCHEMA, CUSTOMER_UPDATE_SCHEMA].map((schema) => ({ schema, file: 'customer-schemas.ts' }));
  }
}

@Schema('http://app/customer.create.schema.json')
export class CreateCustomerDto {
  public name!: string;
  public email!: string;
  public billingAddress!: { street: string; city: string; postalCode: string };

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Schema('http://app/customer.update.schema.json')
export class UpdateCustomerDto {
  public name?: string;
  public email?: string;

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Injectable()
export class CustomerChecks {
  @Autoinject()
  protected Validator!: DataValidator;

  public check() {
    // [false, [{ instancePath: '/billingAddress', keyword: 'required', params: { missingProperty: 'postalCode' }, ... }]]
    const create = this.Validator.tryValidate(new CreateCustomerDto({ name: 'Acme', email: 'office@acme.test', billingAddress: { street: 'Long 1', city: 'Gdańsk' } }));

    // [true, null]: nothing is required in the update
    const rename = this.Validator.tryValidate(new UpdateCustomerDto({ name: 'Acme Ltd' }));

    // [false, [{ keyword: 'additionalProperties', params: { additionalProperty: 'nickname' } }, { keyword: '$merge' }]]
    const unknownField = this.Validator.tryValidate(new UpdateCustomerDto({ nickname: 'acme' }));

    return { create, rename, unknownField };
  }
}
```

## How it works

1. `DataValidator.resolve()` calls `Load()` on every `SchemaSource` in parallel, checks each schema against the JSON Schema meta-schema and registers it under its `$id`. A schema without `$id` or one that fails the check is logged and skipped.
2. Ajv compiles a schema on first use, so a `$ref` resolves as long as the target is registered by then; the order of sources does not matter.
3. `@Schema('<$id>')` stores the id. Validation of an instance looks the schema up by that id at call time.
4. `$merge` and `$patch` come from `ajv-merge-patch`, installed with the first schema that names them. The merged schema is what Ajv validates; a failure reports the inner error plus one `$merge` error.

See [Schema sources](../05-schema-sources.md) and [The `@Schema` decorator](../03-schema-decorator.md) for the details.

## Variations

- **Schemas as files.** List directories in `system.dirs.schemas`; the shipped `FileSystemSource` loads every `.json` file and the `default` export of every `.js`, `.cjs` and `.mjs` file below them.

```ts title="config/app.ts"
import { join } from 'path';

export default {
  system: {
    dirs: {
      schemas: [join(process.cwd(), 'schemas')],
    },
  },
};
```

- **Validate by id without a DTO.** `validator.validate('http://app/address.schema.json', address)`.
- **Patch instead of merge.** `$patch: { source, with: [{ op: 'remove', path: '/required' }] }` applies a JSON Patch (RFC 6902) to the source.
- **Name a schema for OpenAPI without a class.** `DI.register(schema).asMapValue('__schemas__', 'IAuditEntry')` lets `DtoSchemaProvider` answer for that name; see [A named schema without a class](../06-schema-providers.md#a-named-schema-without-a-class).
- **Load only some files.** Subclass `FileSystemSource` and filter `Load()`; see [`FileSystemSource`: subclass or remove](../05-schema-sources.md#filesystemsource-subclass-or-remove).

## Pitfalls

- **A source registered after the first resolve is never asked.** Import the module with the source before anything resolves `DataValidator`, or add the schema later with `addSchema()` ([Accept schemas defined at runtime](06-runtime-schemas.md)).
- **A source that throws stops the boot.** `DataValidator` fails to resolve, and so does every service that injects it. Catch and log inside `Load()` when it reads a database or the network.
- **Duplicate `$id`: the first one wins.** A later schema with the same id is skipped with a warning.
- **An unknown `$ref` fails late.** It passes the startup check and throws on the first validation against the schema that uses it. So does a DTO whose `@Schema('<$id>')` no source registered.
- **`system.dirs.schemas` imports `.js` files.** Point it only at folders that hold schemas, never at a compiled source tree.

## See also

- [Schema sources](../05-schema-sources.md)
- [The `@Schema` decorator](../03-schema-decorator.md)
- [Validator options](../02-validator-options.md): the pre-registered plugins
- [Accept schemas defined at runtime](06-runtime-schemas.md)
