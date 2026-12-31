---
"@spinajs/intl-http": patch
---

`IntlHttpMiddleware` adds its fields to `Vary` with `appendVary()` of `@spinajs/http`. An answer that sets its own `Vary` keeps the `Origin` of CORS beside the `Cookie` and `X-<name>` of this package.
