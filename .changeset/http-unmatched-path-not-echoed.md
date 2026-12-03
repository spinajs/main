---
"@spinajs/http": minor
---

A request no route serves no longer echoes its path. A file served by `StaticFiles`, or any request answered without a route, is logged as `<unmatched>` too. The 404 `detail` is a fixed `Route not found` (it was `Route not found: <METHOD> <path>`), and the error and access log lines, the perf rollup `route` label and the server span's `url.path` say `<unmatched>` in place of the path, with query values redacted as before. A path a route serves only with another method gets that route's declared path everywhere, `instance` included, as a served request does. A secret in a path segment (a reset token sent with the wrong method or to a renamed route) reaches neither the logs nor telemetry, and a scan of distinct paths adds no perf label. `minor`: the 404 text and the logged, labelled and traced values change.
