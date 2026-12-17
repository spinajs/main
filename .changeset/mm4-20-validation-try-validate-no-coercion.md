---
"@spinajs/validation": minor
---

From the 3.x merge-up (#895). `tryValidate(schema, data, { coerceTypes: false })` validates one call without type coercion; a subclass that overrides `tryValidate` must forward the third argument, or `@spinajs/configuration-http` values are validated with coercion again.
