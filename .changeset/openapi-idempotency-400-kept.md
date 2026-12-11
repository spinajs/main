---
'@spinajs/openapi': patch
---

An `@Idempotent` route that reads request arguments documents the idempotency `400` ("The Idempotency-Key header is missing ...") instead of the generic "Bad request" the arguments imply. A status the JSDoc documents, one from the controller's error map and the `401`/`403` of a guarded route stay as they are.
