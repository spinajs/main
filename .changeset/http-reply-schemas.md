---
"@spinajs/http": patch
---

Without a manifest, a route that returns `TooManyRequests<T>`, `BadRequestResponse<T>`, `ForbiddenResponse<T>`, `UnsupportedMediaType<T>`, `Xml<T>` or `RawJsonResponse<T>` is documented with the schema of `T`, not with an empty object named after the class.
