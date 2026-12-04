# Add a custom format or keyword

Teach the validator your domain's value types once, and every schema can use them: `format: 'sku'` for a product code, `acmeCartonOf: 6` for quantities sold in cartons. You subclass `DataValidator`, add them in `createAjv()`, and register the subclass in its place; every package that validates (`@spinajs/http`, sockets, configuration-http) then uses it.

## When to use

- A value has a fixed shape that a `pattern` repeated in twenty schemas would hide: a SKU, a tax id, an IBAN.
- A check needs code (a checksum) or a parameter (`acmeCartonOf: 6`).
- Ajv strict mode throws `unknown format "sku"` or `unknown keyword` for schemas that already use these names.

## What you need

- Packages: `@spinajs/validation`, `@spinajs/di`
- A module imported at application start, before anything resolves `DataValidator`.

## Steps

1. Subclass `DataValidator` and override the protected `createAjv(options)`. Start from `super.createAjv(options)`: it carries the plugins, the `decimal` format and the safety checks.
2. Add a format with `ajv.addFormat(name, { type, validate })` for a single-value check.
3. Add a keyword with `ajv.addKeyword({ keyword, type, schemaType, validate })` for a check with a parameter. Prefix the name (`acme...`) so it never clashes with a standard or `ajv-keywords` keyword.
4. Register the subclass: `DI.register(AcmeValidator).as(DataValidator)`.

```ts sample
import { Autoinject, DI, Injectable } from '@spinajs/di';
import { DataValidator, Schema } from '@spinajs/validation';

const SKU = /^[A-Z]{3}-[0-9]{4}$/;

export class AcmeValidator extends DataValidator {
  // Runs for the coercing instance and for the strict one, so both know the additions.
  protected createAjv(options: object) {
    const ajv = super.createAjv(options);

    // { "type": "string", "format": "sku" }
    ajv.addFormat('sku', { type: 'string', validate: (value: string) => SKU.test(value) });

    // { "type": "integer", "acmeCartonOf": 6 }: the quantity must fill whole cartons
    ajv.addKeyword({
      keyword: 'acmeCartonOf',
      type: 'number',
      schemaType: 'number',
      validate: (cartonSize: number, quantity: number) => quantity % cartonSize === 0,
    });

    return ajv;
  }
}

// at application start, before anything resolves DataValidator
DI.register(AcmeValidator).as(DataValidator);

@Schema({
  type: 'object',
  properties: {
    sku: { type: 'string', format: 'sku' },
    quantity: { type: 'integer', minimum: 1, acmeCartonOf: 6 },
    unitPrice: { type: 'string', format: 'decimal' },
  },
  required: ['sku', 'quantity', 'unitPrice'],
})
export class WholesaleLineDto {
  public sku!: string;
  public quantity!: number;
  public unitPrice!: string;

  constructor(data: object) {
    Object.assign(this, data);
  }
}

@Injectable()
export class WholesaleOrders {
  @Autoinject()
  protected Validator!: DataValidator; // an AcmeValidator

  public check() {
    // [false, [
    //   { instancePath: '/sku', keyword: 'format', params: { format: 'sku' }, ... },
    //   { instancePath: '/quantity', keyword: 'acmeCartonOf', params: {}, ... },
    //   { instancePath: '/unitPrice', keyword: 'format', params: { format: 'decimal' }, ... },
    // ]]
    return this.Validator.tryValidate(new WholesaleLineDto({ sku: 'lamp-1', quantity: 7, unitPrice: '1e3' }));
  }
}
```

## How it works

1. `DataValidator` is a `@Singleton()` resolved by its class. `DI.register(AcmeValidator).as(DataValidator)` makes every resolve of `DataValidator` build an `AcmeValidator`, once.
2. `resolve()` calls `createAjv()` to build the main Ajv instance, then loads the schema sources into it. A second instance without coercion, for [strict schema ids](../02-validator-options.md#strict-schema-ids), is built with `createAjv()` the first time a strict id is validated.
3. Ajv compiles each schema on first use; your format and keyword are known by then.
4. A failure of your keyword is an ordinary Ajv error: `keyword: 'acmeCartonOf'`, and it goes through `sanitizeError()` like any other.

See [Customizing the validator](../08-customizing-the-validator.md) for every member a subclass can use.

## Variations

- **Wrap validation** for metrics or tracing: override `validate()` and `tryValidate()`, which do not call each other; see [Wrap validation: count failures per schema](../08-customizing-the-validator.md#wrap-validation-count-failures-per-schema).
- **A keyword that is a macro.** `ajv.addKeyword({ keyword: 'acmeSku', macro: () => ({ type: 'string', format: 'sku' }) })` expands into other rules.
- **Built-in formats first.** `ajv-formats` already covers `email`, `uri`, `uuid`, `date`, `date-time`, `ipv4` and more, and SpinaJS adds `decimal`; check them before writing your own.

## Pitfalls

- **Register before the first resolve.** `DataValidator` is cached when first resolved; a later registration is ignored by everyone who holds it. In tests, `DI.uncache(DataValidator)` forces a rebuild.
- **Adding to `this.Validator` after `super.resolve()` misses the strict instance.** A strict-id schema that uses the format then throws `unknown format`. Add everything in `createAjv()`.
- **Skipping `super.createAjv()`** loses the plugins, the `decimal` format and the finite-number and throw-safe comparison checks.
- **`@spinajs/configuration` has its own Ajv.** Your formats do not reach config file validation.
- **Do not put request values into your keyword's error `params` or `message`.** `sanitizeError()` does not redact custom keywords.

## See also

- [Customizing the validator](../08-customizing-the-validator.md)
- [Validator options](../02-validator-options.md)
- [Compare fields and use the extra keywords](04-cross-field-rules.md)
- [Registering services](../../di/01-registering-services.md): how `register().as()` overrides
