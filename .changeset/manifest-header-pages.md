---
"@spinajs/manifest": minor
"@spinajs/compiler": minor
"@spinajs/http": patch
---

A `@Paged()` route that answers an array is recorded with `pagination.wire: 'headers'`, so generators can tell a list with paging headers from a `Page<T>` body. `@ExportRequest()` is recorded with the kind `ExportRequestArg`, as an argument the client does not send, and `ExportResponse` is left out of a union reply, so a route that answers a list or its export keeps the reply schema of the list. The documented `Link` of a cursor list no longer says that it is absent on the last page: an exactly full last page can link to an empty one.
