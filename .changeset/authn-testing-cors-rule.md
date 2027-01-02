---
"@spinajs/authn-testing": major
---

The behaviour rule A31 (CORS) and the facet kind `config` are removed. `CorsMiddleware` of `@spinajs/http` and the warning of `authn:check-config` are tested in their own packages. A harness needs no `http.cors` support any more.
