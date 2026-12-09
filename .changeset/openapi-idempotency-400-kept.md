---
'@spinajs/openapi': patch
---

An `@Idempotent` route that reads request arguments documents the idempotency `400` ("The Idempotency-Key header is missing ...") instead of the generic "Bad request" the arguments imply. The idempotency answers are now added before the implied statuses, so a `409` or `422` from the controller's error map also carries the idempotency text (and the `409` its `Retry-After` header). A status the JSDoc documents still wins. The JSDoc builder of `@spinajs/http-swagger` keeps a middleware's 400 the same way.
