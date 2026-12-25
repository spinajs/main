---
"@spinajs/http": major
---

Breaking: `JsonFileResponse` extends `Json` and sends its data from memory instead of through a file on the `fs-temp` provider. It answers no byte ranges and sends no `Last-Modified`, its `ETag` follows `http.etag`, `Content-Type` is `application/json; charset=utf-8`, and `null` data gives an empty body. `options.StatusCode` works, and an `@Idempotent` route can store the reply.

Migration: an `fs-temp` provider configured only for `JsonFileResponse` can go. For a download that needs byte ranges, write the file to a provider and return `FileResponse`.
