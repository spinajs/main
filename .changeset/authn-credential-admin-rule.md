---
'@spinajs/authn': major
'@spinajs/authn-http': patch
'@spinajs/users': major
'@spinajs/users-http': patch
---

`CredentialAdminRule` is a contract of its own, exported from `@spinajs/authn/contracts`, and no longer an `ActionHook`. The new `AuthnCredentialAdminService` of `@spinajs/authn` asks it before the hooks of `authn.admin.credentials` run.

Breaking: `@spinajs/authn` and `@spinajs/authn/hooks` lose `runCredentialAdmin`, `credentialAdminRuleRegistered` and `CREDENTIAL_ADMIN_RULE_ORDER`. `@spinajs/authn/hooks` also loses `CredentialAdminRule`, `CREDENTIAL_ADMIN_REFUSALS`, `CredentialAdminVerdict` and `CredentialAdminRefusal`; import them from `@spinajs/authn/contracts`.

Register your rule with `@Injectable(CredentialAdminRule)` or `.as(CredentialAdminRule)` instead of `ActionHook`; a rule left as an `ActionHook` stops the boot. Every registered rule must still allow an action. Replace `runCredentialAdmin(hooks, input, effect, output)` with `AuthnCredentialAdminService.run(input, effect, output)`.
