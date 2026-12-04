# Validate with zod or another Standard Schema library

`@Schema` also takes a [Standard Schema](https://standardschema.dev) v1 object: a zod 4 schema, a valibot schema or an ArkType type. The DTO, the 400 body and `ValidationFailed` stay the same; you write the rules in the library your team already uses, async refinements included.

## When to use

- The team writes zod schemas already, or shares them with a frontend.
- A rule is easier in code than in JSON Schema: a refinement, a check that calls a service.
- A rule is asynchronous ("this login is free"), which JSON Schema cannot express.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/http`, and the schema library (`zod` here). `@spinajs/validation` does not depend on any of them: it detects the `~standard` member.

## Steps

1. Pass the library's schema to `@Schema`.
2. In a controller, take the DTO with `@Body()` as usual. Route arguments are checked with `validateAsync()`, so async refinements work there.
3. In your own code, call `await validator.validateAsync(dto)`. The synchronous `validate()` and `tryValidate()` throw `InvalidOperation` when the library returns a promise.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { BaseController, BasePath, Body, Ok, Post } from '@spinajs/http';
import { DataValidator, Schema } from '@spinajs/validation';
import { z } from 'zod';

const TAKEN_LOGINS = new Set(['admin', 'root']);

async function isFree(login: string): Promise<boolean> {
  // stands in for a database lookup
  return !TAKEN_LOGINS.has(login);
}

@Schema(
  z.object({
    login: z.string().min(3).max(32).refine(isFree, 'login is taken'),
    email: z.email(),
    age: z.number().int().min(18).optional(),
  }),
)
export class CreateAccountDto {
  public login!: string;
  public email!: string;
  public age?: number;

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@BasePath('accounts')
export class AccountController extends BaseController {
  /** POST /accounts: { "login": "admin", ... } answers 400 with "login is taken" */
  @Post('/')
  public create(@Body() account: CreateAccountDto) {
    return new Ok({ login: account.login });
  }
}

@Injectable()
export class AccountImport {
  @Autoinject()
  protected Validator!: DataValidator;

  public async importOne(row: object) {
    // throws ValidationFailed: details [{ field: '/login', rule: 'standardSchema', message: 'login is taken', params: {} }]
    await this.Validator.validateAsync(new CreateAccountDto(row));
  }
}
```

## How it works

- `DataValidator` sees the `~standard` member and calls `~standard.validate(data)` instead of Ajv.
- Each issue becomes an Ajv-shaped error: `keyword: 'standardSchema'`, a JSON pointer `instancePath` built from the issue path, and the issue message. `ValidationFailed`, `details` and the problem+json body keep their usual shape.
- An issue message that contains any string or number from the validated input is replaced by `Invalid value`, so a library message such as `received hunter2` never reaches the client.
- `validateAsync()` awaits the library's result; `validate()` and `tryValidate()` refuse a promise with `InvalidOperation`.

See [Standard Schema](../03-schema-decorator.md#standard-schema) for every rule.

## Variations

- **valibot or ArkType.** Any object with a `~standard.validate` works the same way, a callable ArkType type included.
- **Publish a JSON Schema for the manifest and OpenAPI.** The compiler never runs a zod schema. Export a literal `<ClassName>JsonSchema` next to the class; see [zod 4 with a JSON Schema for the manifest](../03-schema-decorator.md#zod-4-with-a-json-schema-for-the-manifest).
- **Plain JSON Schema for the rest.** Standard Schema and JSON Schema DTOs live side by side; pick per DTO.

## Pitfalls

- **The schema's output is not applied.** Transforms, defaults, `z.coerce.*` and stripped keys do not change the handler argument: it receives the input as sent. A body `{ "age": "21" }` fails `z.number()` instead of being coerced.
- **Sync calls cannot await.** `validator.validate(dto)` on a schema with an async refinement throws `InvalidOperation`; use `validateAsync()`.
- **The class is not a named schema.** It is not added to `'__schemas__'`, so `getRegisteredSchema('CreateAccountDto')` and `DtoSchemaProvider` return `undefined`; OpenAPI needs the exported JSON Schema literal.
- **A validator that throws** yields a generic `schema validator failed` error, without the library's message.

## See also

- [The `@Schema` decorator](../03-schema-decorator.md#standard-schema)
- [Validate request bodies and query strings](02-validate-request-input.md)
- [Report errors from schemas and business rules](07-report-errors.md)
- [Route arguments](../../http/04-route-arguments.md#validation-and-conversion)
