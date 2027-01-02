---
"@spinajs/validation": minor
"@spinajs/custom-fields": patch
---

`DataValidator.tryValidateRuntimeSchema(schema, data)` checks data against a schema that the application builds while it runs. Equal schemas are compiled once, and the compiled ones no longer pile up: after 2000 they are dropped with their Ajv instance. Custom fields use it for their definitions.
