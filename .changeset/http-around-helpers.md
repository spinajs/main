---
"@spinajs/http": minor
---

Small helpers for route middlewares are exported: `proceedUnlessGone(proceed)` gives the outcome of the route, or `undefined` when the client went away or a deadline answered in place of the route; `routeChainName(route, path)` gives the name of a route as middlewares see it in `path` (`http:GET /items`); `headerFields(value)` splits a header that lists names. A subclass of `ReplayedResponse` overrides the protected `mark(res)` to send a stored reply without `Idempotent-Replayed`.
