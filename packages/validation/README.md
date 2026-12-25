# `@spinajs/validation`

JSON Schema validation for SpinaJS, built on [Ajv](https://ajv.js.org/). `DataValidator` checks data against a schema object, a registered schema id or a class decorated with `@Schema`. Its errors never carry a value of the checked data.

## Install

```sh
npm install @spinajs/validation
```

## Usage

```ts
import { DI } from '@spinajs/di';
import { DataValidator, Schema } from '@spinajs/validation';

@Schema({
  type: 'object',
  properties: { email: { type: 'string', format: 'email' } },
  required: ['email'],
})
class SignUpDto {
  public email: string;
}

const validator = await DI.resolve(DataValidator);

validator.validate(SignUpDto, { email: 'ada@example.com' }); // throws ValidationFailed on invalid data
const [ok, errors] = validator.tryValidate(SignUpDto, { email: 'ada' });
```

## Documentation

- [Package overview](../../docs/validation/README.md)
- [Validating data](../../docs/validation/01-validating-data.md)
- [Validator options](../../docs/validation/02-validator-options.md)
- [The `@Schema` decorator](../../docs/validation/03-schema-decorator.md)
- [Runtime schemas](../../docs/validation/04-runtime-schemas.md)
- [Schema sources](../../docs/validation/05-schema-sources.md)
- [Schema providers](../../docs/validation/06-schema-providers.md)
- [Validation errors](../../docs/validation/07-validation-errors.md)
- [Customizing the validator](../../docs/validation/08-customizing-the-validator.md)
- [DTO constraints with JSDoc tags](../../docs/validation/09-dto-constraints-jsdoc.md)
- [Validation from the manifest](../../docs/validation/10-manifest-validation.md)
- [Recipes](../../docs/validation/recipes/README.md)
