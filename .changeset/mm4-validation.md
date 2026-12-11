---
"@spinajs/validation": patch
---

From the 3.x merge-up: `tryValidate(schema, data, { coerceTypes: false })` validates without type coercion (#895); the non-finite number check is shared with `@spinajs/configuration` (#917).
