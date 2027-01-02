---
"@spinajs/authn-local": major
---

**Breaking:** `QueueAuthnMailDispatcher` sends its job with `AuthnMailJob.emit()`. `AuthnMailJob.of()` and the constructor argument of `QueueAuthnMailDispatcher` are gone.

- To queue an authn mail yourself, call `dispatch(request)` of the dispatcher, or `AuthnMailJob.emit({ identityType, identityId, purpose, ttlSeconds, requestedAt })` with `requestedAt` as an ISO string.
- A test that gave the dispatcher a queue registers it as `QueueService` in the root container instead.
