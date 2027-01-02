---
"@spinajs/openapi": minor
"@spinajs/http-swagger": minor
---

`manifestToOpenApi()` documents the paging headers of `@Paged()` lists and, on an `@ExportRequest()` route, the export types with the 406 and the 400. The new option `exportTypes` says which media types the app exports; without it a route documents the types it names. `SwaggerService` passes those of the registered `TabularRenderer` classes.
