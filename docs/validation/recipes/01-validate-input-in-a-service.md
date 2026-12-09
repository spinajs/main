# Validate input in a service

Attach a JSON schema to a DTO class with `@Schema`, inject `DataValidator`, and check the data before the service acts on it. You get coerced types, filled defaults and errors that never echo the input back.

## When to use

- A service receives data from outside the HTTP layer: a queue message, an import row, a webhook, a CLI argument.
- You want one schema per DTO, kept next to the class, instead of hand-written `if` checks.
- A failure should either abort the call (`validate()`) or be an expected branch (`tryValidate()`).

## What you need

- Packages: `@spinajs/validation`, `@spinajs/di`
- Importing `@spinajs/validation` registers everything; there is no bootstrapper. The Ajv options come from the `validation` config key; the defaults are fine to start ([Validator options](../02-validator-options.md)).

## Steps

1. Declare the DTO and attach its schema with `@Schema`. Give the class a constructor that copies the data: callers (and `@spinajs/http`) build it with `new Dto(data)`.
2. Inject `DataValidator` with `@Autoinject()`. It is a singleton; resolving it builds Ajv and loads the schema sources once.
3. Call `validate(dto)` when invalid data should throw `ValidationFailed`, or `tryValidate(dto)` when you want `[isValid, errors]`.
4. Validate a copy when the caller must keep the original: coercion and defaults write into the validated object.

```ts sample
import { Autoinject, DI, Injectable } from '@spinajs/di';
import { DataValidator, Schema, ValidationFailed } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    email: { type: 'string', format: 'email' },
    age: { type: 'integer', minimum: 18 },
    newsletter: { type: 'boolean', default: false },
  },
  required: ['email'],
})
export class SignUpDto {
  public email!: string;
  public age?: number;
  public newsletter!: boolean;

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Injectable()
export class SignUpService {
  @Autoinject()
  protected Validator!: DataValidator;

  /** Throws ValidationFailed; @spinajs/http answers it with 400. */
  public signUp(input: Record<string, unknown>): SignUpDto {
    const dto = new SignUpDto(structuredClone(input));
    this.Validator.validate(dto);
    return dto;
  }

  /** For an import preview: a bad row is a result, not an exception. */
  public problems(input: Record<string, unknown>): string[] {
    const [isValid, errors] = this.Validator.tryValidate(new SignUpDto(structuredClone(input)));
    return isValid ? [] : (errors ?? []).map((e) => `${e.instancePath || '(root)'} ${e.keyword}`);
  }
}

export async function demo() {
  // SignUpService injects an AsyncService, so it resolves asynchronously too
  const service = await DI.resolve(SignUpService);

  const dto = service.signUp({ email: 'jan@example.com', age: '21' });
  // { email: 'jan@example.com', age: 21, newsletter: false }
  console.log(dto);

  try {
    service.signUp({ email: 'jan', age: 16 });
  } catch (err) {
    if (!(err instanceof ValidationFailed)) throw err;
    // '/email: /email must be a valid email; /age: /age must be at least 18'
    console.log(err.getSummary());
    // [{ field: '/age', rule: 'minimum', message: '/age must be at least 18', params: { comparison: '>=', limit: 18 } }]
    console.log(err.getFieldErrors('/age'));
  }

  // ['(root) required']
  console.log(service.problems({}));
}
```

## How it works

1. `@Schema(schema)` stores the schema as metadata on the class prototype and registers it under the class name.
2. `validate(dto)` and `tryValidate(dto)` with one argument read that metadata from the instance. With two arguments, the first is a schema object, a registered `$id` or a `@Schema` class.
3. Ajv validates with the `validation` options: by default it reports every error (`allErrors`), converts `'21'` to `21` (`coerceTypes`) and writes `default` values (`useDefaults`).
4. Each Ajv error is reduced by `sanitizeError()`: no value from the data survives in the error, the exception or a 400 body.
5. `validate()` throws `ValidationFailed` for a schema failure, and `InvalidArgument` when the data is `null` / `undefined` or no schema is found.

See [Validating data](../01-validating-data.md#how-it-works) for the full flow and [Validation errors](../07-validation-errors.md) for the error shape.

## Variations

- **Validate a plain object against a class schema.** `validator.validate(SignUpDto, body)` reads the `@Schema` of the class; no instance needed.
- **Validate against a registered schema.** `validator.validate('http://app/invoice.schema.json', invoice)` uses a schema loaded from `system.dirs.schemas` or a `SchemaSource`; see [Share schemas](03-share-schemas.md).
- **An inline schema.** `validator.tryValidate({ type: 'object', ... }, data)` for a one-off check. Build the object once (a module constant), not on every call.
- **No coercion for sensitive input.** Schemas whose `$id` starts with a `validation.strict.idPrefixes` entry (`authn.` and `authz.` by default) run on an Ajv instance without `coerceTypes`: `{ "login": 123 }` fails `type: 'string'` instead of becoming `'123'`. Add your own prefix in config:

```ts
// config/validation.ts
export default {
  validation: {
    strict: { idPrefixes: ['billing.'] },
  },
};
```

## Pitfalls

- **The one-argument form needs an instance.** `validator.validate(SignUpDto)` passes the constructor as data; it carries no schema, so it throws `InvalidArgument('objects schema is not set')`. Pass `new SignUpDto(body)`, or the class and the data as two arguments.
- **Validation changes the data.** Pass `structuredClone(input)` when the caller must keep its object as it was.
- **A `required` error sits on the parent.** A missing `email` has `field: '(root)'` and `params.missingProperty: 'email'`, so `getFieldErrors('/email')` does not find it.
- **`DataValidator` resolves asynchronously.** `await DI.resolve(DataValidator)` and `await` every service that injects it.

## See also

- [Validating data](../01-validating-data.md)
- [The `@Schema` decorator](../03-schema-decorator.md)
- [Validator options](../02-validator-options.md)
- [Validate request bodies and query strings](02-validate-request-input.md)
- [Report errors from schemas and business rules](07-report-errors.md)
