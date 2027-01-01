---
"@spinajs/manifest": minor
"@spinajs/compiler": patch
---

`routeKey(route)` is exported from `@spinajs/manifest`: the id of a route (`GET /orders/:id`), as a manifest diff and `authz.entryPoints` carry it. The compiler and the merge of fragments use it in place of their own copies; no id changes.
