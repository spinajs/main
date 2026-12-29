---
"@spinajs/authn": major
"@spinajs/authn-http": major
"@spinajs/authn-keys": major
"@spinajs/authn-local": major
"@spinajs/authn-oidc": patch
"@spinajs/authn-orm": major
"@spinajs/authn-session": major
"@spinajs/authn-token": major
"@spinajs/authn-totp": major
"@spinajs/authn-webauthn": major
"@spinajs/authz": major
"@spinajs/authz-abac": major
"@spinajs/authz-fs": major
"@spinajs/authz-http": major
"@spinajs/authz-http-admin": major
"@spinajs/authz-orm": major
"@spinajs/authz-queue": major
"@spinajs/authz-rbac": major
"@spinajs/authz-rebac": major
"@spinajs/authz-workflow": major
---

These packages register their configuration schema once, when they are imported, and no longer again from a `Bootstrapper`. The classes that only did that are removed: `AuthnConfigBootstrapper`, `AuthnHttpConfigBootstrapper`, `AuthnKeysConfigBootstrapper`, `AuthnLocalConfigBootstrapper`, `AuthnOrmConfigBootstrapper`, `AuthnSessionConfigBootstrapper`, `AuthnTokenConfigBootstrapper`, `AuthnTotpConfigBootstrapper`, `AuthnWebAuthnConfigBootstrapper`, `AuthzConfigBootstrapper`, `AbacConfigBootstrapper`, `AuthzFsConfigBootstrapper`, `AuthzHttpConfigBootstrapper`, `AuthzHttpAdminConfigBootstrapper`, `AuthzOrmConfigBootstrapper`, `AuthzQueueConfigBootstrapper`, `RbacConfigBootstrapper`, `RebacConfigBootstrapper` and `AuthzWorkflowConfigBootstrapper`. `@spinajs/authn` now registers its schema at import too; before, only its bootstrapper did.

Migration: delete imports and `DI.unregister()` calls of the removed classes. A package imported before the configuration resolves needs nothing.
