---
"@spinajs/cache-http": minor
---

A stored `@ResponseCache` reply also depends on the tags its action reports on `req.storage.responseReads`, so invalidating one drops it; a reply whose reported reads cannot be vouched for is not stored unless the route names tags. A matching `If-None-Match` is answered 304 before the stored reply is read, except on a route with a middleware that has an `onAfter` hook, where the stored reply answers it as before, and on every route while a server middleware declaring `PerPrincipalReply` is registered.
