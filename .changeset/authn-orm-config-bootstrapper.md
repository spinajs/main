---
"@spinajs/authn-orm": patch
---

`AuthnOrmConfigBootstrapper` registers the `authn` configuration schema on every boot, so its defaults and checks survive `DI.clearCache()`.
