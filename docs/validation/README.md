# `@spinajs/validation`

JSON Schema validation, built on [Ajv 8](https://ajv.js.org/). `DataValidator` checks data against an inline schema, a registered `$id`, a class decorated with `@Schema` or a Standard Schema such as zod's. Its `ValidationFailed` errors never carry a request value.

## Install

```sh
npm install @spinajs/validation
```

Importing the package registers everything it ships: `DataValidator`, `FileSystemSource` and `ManifestSchemaSource` as `SchemaSource`s, `DtoSchemaProvider` as a `SchemaProvider`, and the configuration schema of the `validation` key. There is no bootstrapper to run.

## Features

### Guide

| Feature | What it does |
| --- | --- |
| [Validating data](01-validating-data.md) | Check data against a schema object, a schema id or a DTO class; throw or get a result |
| [The `@Schema` decorator](03-schema-decorator.md) | Attach a schema to a DTO class, as JSON Schema or from a library such as zod |
| [Validator options](02-validator-options.md) | Report every error, strip unknown properties, fill defaults, convert types |
| [Validation errors](07-validation-errors.md) | What a failed check returns or throws, how to report it, why it holds no request value |
| [DTO constraints with JSDoc tags](09-dto-constraints-jsdoc.md) | Add a length, a format or a pattern to a property with a tag in its comment |

### Schemas and extension

| Feature | What it does |
| --- | --- |
| [Runtime schemas](04-runtime-schemas.md) | Add, remove and check schemas that a plugin, a tenant or an admin defines |
| [Schema sources](05-schema-sources.md) | Load schemas at startup from files, the manifest, code or a database |
| [Schema providers](06-schema-providers.md) | Turn a type name into its JSON schema, for OpenAPI and other tools |
| [Validation from the manifest](10-manifest-validation.md) | Check data against the schemas the build derives from your TypeScript types |
| [Customizing the validator](08-customizing-the-validator.md) | Add formats and keywords, or run your own code around each validation |
| [Recipes](recipes/README.md) | Step-by-step guides, from checking input to runtime schemas, custom formats and zod |

## Quick start

```ts sample
import { DI } from '@spinajs/di';
import { DataValidator, Schema, ValidationFailed } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    email: { type: 'string', format: 'email' },
    displayName: { type: 'string', minLength: 2, maxLength: 64 },
  },
  required: ['email'],
})
class SignUpDto {
  public email!: string;
  public displayName?: string;
}

export async function signUp(input: SignUpDto) {
  const validator = await DI.resolve(DataValidator);

  try {
    validator.validate(input);
  } catch (err) {
    if (err instanceof ValidationFailed) {
      // "/email: /email must be a valid email"
      return { ok: false, reason: err.getSummary() };
    }
    throw err;
  }

  return { ok: true };
}
```

## Not in this package

It does not validate HTTP or socket input by itself: `@spinajs/http` and `@spinajs/http-socket` call it for their arguments. It does not validate configuration files: `@spinajs/configuration` has its own Ajv instance.

## Extension points at a glance

| Extension point | DI token and lifetime | How you plug in | Page |
| --- | --- | --- | --- |
| `DataValidator` | Class `DataValidator`, singleton, `AsyncService` | `DI.register(MyValidator).as(DataValidator)` before the first resolve | [Customizing the validator](08-customizing-the-validator.md) |
| `SchemaSource` | Abstract class `SchemaSource`, list (`@Autoinject(SchemaSource)`), each element a singleton | `@Injectable(SchemaSource)` on your class; all sources load | [Schema sources](05-schema-sources.md) |
| `FileSystemSource` | Registered under `SchemaSource`, singleton | Subclass it; `DI.unregister(FileSystemSource)` to drop it | [Schema sources](05-schema-sources.md#filesystemsource-subclass-or-remove) |
| `SchemaProvider` | Abstract class `SchemaProvider`, list (`Array.ofType(SchemaProvider)`), singleton per implementation | `@Injectable(SchemaProvider)` on your class | [Schema providers](06-schema-providers.md) |
| Named schema map | Value map `'__schemas__'` (token `SCHEMAS`), keyed by type name | `@Schema` on a class, or `DI.register(schema).asMapValue('__schemas__', name)` | [Schema providers](06-schema-providers.md#a-named-schema-without-a-class) |
| `ValidationFailed` | Plain exception class, not in DI | Throw it from your own checks; subclass it | [Validation errors](07-validation-errors.md) |

## Related packages

- [`@spinajs/http`](../http/04-route-arguments.md#validation-and-conversion): validates route arguments with `DataValidator` (or with the [manifest's schemas](10-manifest-validation.md)) and answers `ValidationFailed` with 400, unless a route's [`@OnError`](../http/11-error-handling.md#route-error-handlers) handler answers it differently.
- [`@spinajs/http-socket`](../http-socket/03-handler-arguments.md): validates socket payloads; `ValidationFailed` becomes `invalid_argument`.
- [`@spinajs/http-swagger`](../http-swagger/04-named-schemas-and-schema-providers.md): asks every `SchemaProvider` for named types.
- [`@spinajs/orm`](../orm/11-json-schema.md): ships `ModelSchemaProvider`, a `SchemaProvider` for models.
- [`@spinajs/configuration-http`](../configuration-http/03-value-schemas.md): validates configuration values against schemas registered here.
- [`@spinajs/configuration`](../configuration/06-schema-validation.md): supplies the `validation` options; validates config with its own Ajv instance.
- [`@spinajs/di`](../di/06-multiple-implementations.md): the `Array.ofType` lists that collect sources and providers.
