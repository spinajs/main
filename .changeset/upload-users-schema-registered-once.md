---
"@spinajs/configuration-db-source": patch
"@spinajs/email-verification": major
"@spinajs/http-socket": major
"@spinajs/http-swagger": major
"@spinajs/idempotency": major
"@spinajs/orm-history": major
"@spinajs/orm-threading": major
"@spinajs/replay": major
"@spinajs/upload": major
"@spinajs/users": major
"@spinajs/users-http": major
---

These packages register their configuration schema once, when they are imported, and no longer again from a `Bootstrapper`. The classes that only did that are removed: `EmailVerificationConfigBootstrapper`, `SocketConfigBootstrapper`, `SwaggerConfigBootstrapper`, `IdempotencyConfigBootstrapper`, `AuditDataConfigBootstrapper`, `OrmThreadingConfigBootstrapper`, `ReplayConfigBootstrapper`, `UploadConfigBootstrapper`, `CredentialAdminConfigBootstrapper` and `UsersHttpConfigBootstrapper`.

Migration: delete imports and `DI.unregister()` calls of the removed classes. A package imported before the configuration resolves needs nothing.
