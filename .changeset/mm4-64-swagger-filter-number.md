---
"@spinajs/http-swagger": patch
---

From the 3.x merge-up (#790): the OpenAPI document types a `@Filter` value as text, any number, a boolean or a list, so a decimal value for a float column is no longer outside the documented schema.
