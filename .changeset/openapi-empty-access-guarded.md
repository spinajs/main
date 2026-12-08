---
"@spinajs/openapi": patch
---

A route whose `@Access` permissions the build could not read (`access: []` in the manifest) is documented as guarded: `401` and `403`, `x-authz-permission: []` and the document security. It was documented like a route without an authz check.
