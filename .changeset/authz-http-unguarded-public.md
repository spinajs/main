---
"@spinajs/authz-http": patch
---

The unguarded-routes report at http start no longer names a route marked `@Public(reason)`, on the route or on its class: such a route is open on purpose, as with `@AllowAnonymous()`. Under `authz.http.unguardedRoutes: 'throw'` an app with a `@Public` health or login route now boots. The warning and the error list `@Public` among the accepted decorators.
