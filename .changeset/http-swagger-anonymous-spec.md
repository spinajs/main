---
"@spinajs/http-swagger": patch
---

`GET /docs/swagger.json` no longer shows callers who are not signed in the `x-authz-*` extensions or the `**Access:** requires` lines; a signed-in caller gets the full document. Both are sent with `Cache-Control: no-store`. A tool that downloads the document without credentials and reads `x-authz-*` must sign in, run `spinajs generate:openapi`, or call `SwaggerService.getSpec()`. A controller of your own that serves `getSpec()` to everyone still serves the full document: switch it to `specFor('anonymous')`.
