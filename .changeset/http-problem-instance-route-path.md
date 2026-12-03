---
"@spinajs/http": minor
---

The problem body's `instance` and the request URL in log lines no longer echo a path parameter's value, which can be a secret (a reset token, a signed link part). `instance` is now the path of the route the request matched, as declared (`/reset/:token`), and is left out when no route serves the method and path. The access log, slow request warning, request deadline, reply pipeline, CSRF refusal, body limit and error log lines log the same route path with the query values redacted; a request no route matched keeps its path. `minor`, not `patch`: a client sees another `instance` value in every problem body of a route with parameters, and none on a 404 for an unknown path.
