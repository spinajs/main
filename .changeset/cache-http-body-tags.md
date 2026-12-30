---
"@spinajs/cache-http": minor
---

A stored `@ResponseCache` reply also depends on the tags its action reports on `req.storage.responseReads`, so invalidating one drops it; a reply whose reported reads cannot be vouched for is not stored unless the route names tags.
