# Compare fields and use the extra keywords

Rules such as "the confirmation equals the password" or "the end date is not before the start date" need one field to read another. `DataValidator` runs Ajv with `$data` always on and ships `ajv-formats` and `ajv-keywords`, so these rules stay in the schema instead of in code after it.

## When to use

- A field must equal, exceed or follow another field: password confirmation, date ranges, a maximum that depends on a minimum.
- Input needs normalizing before it is checked: trimmed and lower-cased e-mails.
- An array must not repeat a key (`sku`), or a number must fall in a range.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/di`
- Nothing to configure: `$data: true` is forced, and the keyword plugins install themselves with the first schema that uses them ([Validator options](../02-validator-options.md#how-it-works)).

## Steps

1. Replace a fixed rule value with `{ $data: '<relative JSON pointer>' }`. `'1/password'` means "one level up, then `password`": from `/confirm` that is the sibling `/password`.
2. For dates, combine `format: 'date'` with `formatMinimum` / `formatMaximum` from `ajv-formats`; both take `$data`.
3. Use `ajv-keywords` for the rest: `transform` rewrites a string before the other rules run, `uniqueItemProperties` refuses repeated keys in an array of objects, `range` is `minimum` plus `maximum` in one keyword.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { DataValidator, Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: {
    email: { type: 'string', transform: ['trim', 'toLowerCase'], format: 'email' },
    password: { type: 'string', minLength: 10 },
    passwordConfirmation: { const: { $data: '1/password' } },
  },
  required: ['email', 'password', 'passwordConfirmation'],
})
export class RegisterDto {
  public email!: string;
  public password!: string;
  public passwordConfirmation!: string;

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Schema({
  type: 'object',
  properties: {
    validFrom: { type: 'string', format: 'date' },
    validTo: { type: 'string', format: 'date', formatMinimum: { $data: '1/validFrom' } },
    discountPercent: { type: 'integer', range: [1, 90] },
    items: {
      type: 'array',
      minItems: 1,
      uniqueItemProperties: ['sku'],
      items: {
        type: 'object',
        properties: { sku: { type: 'string' }, price: { type: 'string', format: 'decimal' } },
        required: ['sku', 'price'],
      },
    },
  },
  required: ['validFrom', 'validTo', 'items'],
})
export class PromotionDto {
  public validFrom!: string;
  public validTo!: string;
  public discountPercent?: number;
  public items!: { sku: string; price: string }[];

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Injectable()
export class PromotionChecks {
  @Autoinject()
  protected Validator!: DataValidator;

  public run() {
    const registration = new RegisterDto({ email: '  Jan@Example.COM ', password: 'correct horse', passwordConfirmation: 'correct hose' });
    // [false, [{ instancePath: '/passwordConfirmation', keyword: 'const', params: { $data: '1/password' },
    //   message: 'must pass "const" against the value at $data "1/password"', ... }]]
    const registered = this.Validator.tryValidate(registration);
    // 'jan@example.com': transform rewrote the field before format ran
    console.log(registration.email);

    // validTo before validFrom, discount over 90, the same sku twice
    const promotion = this.Validator.tryValidate(
      new PromotionDto({
        validFrom: '2026-05-10',
        validTo: '2026-05-01',
        discountPercent: 95,
        items: [
          { sku: 'LMP-0001', price: '19.90' },
          { sku: 'LMP-0001', price: '17.50' },
        ],
      }),
    );
    // keywords: formatMinimum (/validTo), maximum and range (/discountPercent), uniqueItemProperties (/items)
    return { registered, promotion };
  }
}
```

## How it works

- `$data` is resolved against the validated data at run time, so one compiled schema serves every request.
- Errors of a `$data` rule name the pointer, never the referenced value: `params: { $data: '1/password' }`. A 400 built from them cannot echo the password back; see [`sanitizeError()`](../07-validation-errors.md#sanitizeerror).
- `transform` writes the normalized value back into the object you validate, like `coerceTypes` and `useDefaults` do.
- `decimal` is a SpinaJS format for exact decimal text (`'19.90'`, not `'1e3'`), registered on every `DataValidator` instance.
- `ajv-merge-patch` and `ajv-keywords` are installed on the Ajv instance the first time a schema names one of their keywords, so an app that uses none of them does not pay for them at boot.

## Variations

- **Other `ajv-keywords`.** `instanceof`, `regexp`, `prohibited`, `deepRequired` and the rest of the [ajv-keywords list](https://github.com/ajv-validator/ajv-keywords#keywords) work the same way.
- **A maximum read from another field.** `maxQuantity: { type: 'integer' }, quantity: { type: 'integer', maximum: { $data: '1/maxQuantity' } }`.
- **Comparisons that need a database** (an existing e-mail, a known team): validate the schema first, then throw `ValidationFailed` from the service; see [Report errors from schemas and business rules](07-report-errors.md).

## Pitfalls

- **The pointer is relative to the field that holds the rule.** From `/validTo`, the sibling is `1/validFrom`; `0/validFrom` would look inside `validTo`.
- **`$data` pointing at a missing field skips the rule.** Ajv passes a `$data` rule whose value is `undefined`; list the referenced field in `required`.
- **`transform` and coercion change the caller's object.** Validate a copy when the original must stay as it was.
- **Do not put request values into custom error `params`.** The redaction covers `$data` rules and the standard value-bearing keywords only.

## See also

- [Validator options](../02-validator-options.md)
- [Validation errors](../07-validation-errors.md)
- [Add a custom format or keyword](05-custom-format-and-keyword.md)
- [DTO constraints with JSDoc tags](../09-dto-constraints-jsdoc.md): the `decimal` format on derived schemas
