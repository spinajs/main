---
"@spinajs/authn": major
"@spinajs/authn-testing": major
---

`authn:check-config` no longer reports an empty `http.cors.origins`, and `AuthnConfigFinding` has no topic `cors`. `@spinajs/http` logs that warning itself when the application starts, with or without authn. The behaviour kit has no facet `A31/config` and no facet kind `config` any more.
