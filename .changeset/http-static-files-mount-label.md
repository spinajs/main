---
"@spinajs/http": minor
---

A file `StaticFiles` serves is logged, perf-labelled and traced as its mount, `<Route>/*` (`/public/*`), taken from the `http.Static` entry, instead of as `<unmatched>` (and, before that, as its request path). A file name can be a capability URL, so it never reaches a log line, a label or a span; each mount is its own label, and the access log of a single-page app tells its asset mounts apart again. A path that falls through to routing is labelled as routing answers it; the bare 404 or 403 of `Options.fallthrough: false` keeps the mount label. `minor`: the logged, labelled and traced value of a static request changes.
