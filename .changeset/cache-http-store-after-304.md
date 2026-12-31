---
"@spinajs/cache-http": patch
---

A `@ResponseCache` route is stored again when a client that polls with `If-None-Match` asks after the stored reply ended. Express answers such a request 304 after the action, and before this fix that 304 was not stored, so the action ran on every poll while the client held the current `ETag`. The stored reply keeps the `Content-Type` of the action.
