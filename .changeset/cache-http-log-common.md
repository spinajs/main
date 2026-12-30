---
"@spinajs/cache-http": patch
---

`@spinajs/cache-http` takes its logger from `@spinajs/log-common` and no longer depends on `@spinajs/log`. The warnings that say why a route runs uncached use `Log.warnOnce()`: each is written once per route and process, also when the process serves the route from more than one container. A logger that cannot be made, for example because a log rule names an unknown target, no longer fails the request.
