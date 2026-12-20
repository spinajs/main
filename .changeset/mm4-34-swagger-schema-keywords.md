---
"@spinajs/http-swagger": patch
---

From the 3.x merge-up (#920): the OpenAPI document leaves out a keyword whose value is an ajv `$data` reference, turns a `$ref` to another schema's `$id` into a component `$ref`, and keeps `default`.
