---
"@spinajs/authz-http": patch
---

From the 3.x merge-up: `@AllowAnonymous()` on a route lifts the controller's authentication policy (#898); the parent `node_modules` directory is listed as a config place only when it exists (#901); a slot policy that is turned `off` answers 404 `Route not found`, as a path no route matches.
