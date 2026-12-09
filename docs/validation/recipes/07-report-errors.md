# Report errors from schemas and business rules

Turn `ValidationFailed` into one message per form field, and throw the same exception from checks a schema cannot express (an e-mail already taken, an unknown team). Clients then handle one 400 shape for every kind of input error, and no error ever carries the submitted value.

## When to use

- A UI shows a message next to each field.
- A rule needs the database or another service, but its failure is still "your input is wrong".
- You validate parts of a bigger document (rows of an import) and the errors must point at the right row.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/di`
- `@spinajs/http` answers `ValidationFailed`, and any subclass of it, with 400; see [Problem bodies](../../http/11-error-handling.md#problem-bodies).

## Steps

1. Validate the shape with the schema first (`tryValidate()` collects the errors without throwing).
2. Run the business checks on the data that passed, and add an error per failure: `instancePath` points at the field, `keyword` names the rule, `params` holds only non-sensitive facts.
3. Throw `new ValidationFailed(message, errors)` when anything failed.
4. On the client side (or in a server-rendered form), read `details`: `field`, `rule`, `message`, `params`. A `required` error sits on the parent; the missing field is `params.missingProperty`.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { DataValidator, IValidationError, ValidationFailed } from '@spinajs/validation';

const MEMBER_ROW = {
  type: 'object',
  properties: {
    email: { type: 'string', format: 'email' },
    team: { type: 'string', minLength: 1 },
  },
  required: ['email', 'team'],
};

/** Thrown when an import parsed but breaks the business rules. @spinajs/http still answers 400. */
export class MemberImportRejected extends ValidationFailed {}

@Injectable()
export class MemberImport {
  @Autoinject()
  protected Validator!: DataValidator;

  public check(rows: Record<string, unknown>[], knownTeams: Set<string>, takenEmails: Set<string>) {
    const problems: IValidationError[] = [];

    rows.forEach((row, index) => {
      const [isValid, errors] = this.Validator.tryValidate(MEMBER_ROW, row);
      if (!isValid) {
        // re-root at the row, so the client can point at it
        problems.push(...(errors ?? []).map((e) => ({ ...e, instancePath: `/rows/${index}${e.instancePath}` })));
        return;
      }

      if (!knownTeams.has(row.team as string)) {
        problems.push({ instancePath: `/rows/${index}/team`, schemaPath: '#/properties/team', keyword: 'knownTeam', params: {}, message: 'team does not exist' });
      }
      if (takenEmails.has(row.email as string)) {
        // describe the rule, never copy the e-mail into the error
        problems.push({ instancePath: `/rows/${index}/email`, schemaPath: '#/properties/email', keyword: 'unique', params: {}, message: 'e-mail is already registered' });
      }
    });

    if (problems.length > 0) {
      throw new MemberImportRejected('member import rejected', problems);
    }
  }
}

/** The first message per field, keyed by JSON pointer: what a form shows next to its inputs. */
export function messagesByField(err: ValidationFailed): Record<string, string> {
  const byField: Record<string, string> = {};
  for (const detail of err.details) {
    const field = detail.rule === 'required' ? `${detail.field === '(root)' ? '' : detail.field}/${String(detail.params?.missingProperty)}` : detail.field;
    byField[field] ??= detail.message;
  }
  return byField;
}

export function demo(memberImport: MemberImport) {
  try {
    memberImport.check([{ email: 'ann@acme.test', team: 'ops' }, { team: 'sales' }], new Set(['sales']), new Set(['ann@acme.test']));
  } catch (err) {
    if (!(err instanceof ValidationFailed)) throw err;
    // {
    //   '/rows/0/team': 'team does not exist',
    //   '/rows/0/email': 'e-mail is already registered',
    //   '/rows/1/email': "Field 'email' is required",
    // }
    return messagesByField(err);
  }
  return {};
}
```

## How it works

- The constructor reduces every error with `sanitizeError()` into `parameter` and builds `details`, one `{ field, rule, message, params }` per error. `field` is the `instancePath`, or `(root)`.
- `message` is the error's own `message` when it has one. With `validation.messages: false` (the default) Ajv errors have none, so `ValidationFailed` builds one from `keyword` and `params`, for example `Field 'email' is required` or `/age must be at least 18`; see [Messages](../07-validation-errors.md#messages).
- The schema passed as the third constructor argument is kept as a non-enumerable property: available on the server, absent from `JSON.stringify(err)` and from the 400 body.
- `@spinajs/http` maps the exception by class name up the prototype chain, so `MemberImportRejected` answers 400 like `ValidationFailed`.

## Variations

- **One line for logs.** `err.getSummary()` joins `field: message` pairs with `; `.
- **Errors under one field.** `err.getFieldErrors('/rows/0')` returns the details of `/rows/0` and everything below it.
- **What the field had to satisfy.** `err.getFieldRequirements('email')` walks the schema's `properties` and returns the rule node, for a hint next to the input (it follows `properties` only, not `$ref` or `items`).
- **Translated messages.** Map `rule` and `params` to your own texts instead of reading `message`, which depends on `validation.messages`.

## Pitfalls

- **Never put the submitted value into `params` or `message`.** A hand-built error is redacted only for `$data` rules and the standard value-bearing keywords; `{ params: { value: email } }` would reach the client and the logs.
- **`getFieldErrors('/email')` does not find a missing `email`.** The `required` error is on the parent (`(root)`); read `params.missingProperty` as `messagesByField()` does.
- **Missing data or an unknown schema is not a `ValidationFailed`.** `validate()` throws `InvalidArgument` for those, which answers 400 without `errors`.

## See also

- [Validation errors](../07-validation-errors.md)
- [Error handling](../../http/11-error-handling.md)
- [HTTP error mapping](../../exceptions/03-http-error-mapping.md)
- [Validate input in a service](01-validate-input-in-a-service.md)
