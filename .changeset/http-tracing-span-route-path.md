---
"@spinajs/http": minor
---

The server span's `url.path` no longer carries a path parameter's value, which can be a secret (a reset token, a session handle). For a request a route serves it is the route path as declared (`/reset/:token`), the same value as `http.route`; a request no route matched keeps its request path. The attribute is set when the span ends, once the route is known, so a span processor or sampler reading the span at its start sees no `url.path`. `minor`, not `patch`: a trace query or dashboard that filtered on concrete `url.path` values sees other values.
