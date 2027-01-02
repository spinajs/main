---
"@spinajs/authn": major
"@spinajs/authn-local": major
"@spinajs/users": major
---

`PasswordService.set()`, an admin `expire()` and `PasswordResetService.redeemReset()` throw `InvalidOperation` before they store a password when the process cannot end the sessions or tokens of the identity: `@spinajs/authn-session` is not imported, or `authn.local.reset.revokeTokens` is on and `@spinajs/authn-token` is installed but not imported. The error names the import. Before, a missing `@spinajs/authn-session` failed after the password was stored, and a missing `@spinajs/authn-token` kept the tokens without a message. This covers `authn:password`: list the imports in `system.cli.imports`. A new account needs neither package: `rbac:user-create --password` and self-service registration work without them, because `set()` takes `newIdentity: true` for an account that was just created.

Migration: when `@spinajs/authn-token` is installed, import it in every process that sets passwords.
