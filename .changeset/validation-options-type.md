---
"@spinajs/validation": major
---

Breaking, types only: `IValidationOptions` takes every option of Ajv, such as `coerceTypes: 'array'`, `removeAdditional: 'all'` or `discriminator: true`, so a `validation` config file can use the type. A `DataValidator` subclass that reads `this.Options` finds every field optional, and `coerceTypes`, `useDefaults` and `removeAdditional` may be a string. Migration: `Boolean(this.Options.coerceTypes)` where a boolean is needed.
