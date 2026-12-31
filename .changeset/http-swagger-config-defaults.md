---
"@spinajs/http-swagger": patch
---

`http.controllers.route.prefix`, `http.Static` and `system.manifest` are read without defaults in code: the configuration schemas of `@spinajs/http` and `@spinajs/configuration` fill them.
