---
'@spinajs/authn': minor
'@spinajs/authn-orm': minor
'@spinajs/authn-testing': minor
'@spinajs/authn-webauthn': major
---

`RecoveryCodeStore` in `@spinajs/authn/contracts` holds the recovery codes of an identity for its MFA steps: `issue`, `redeem` and `remove`. `@spinajs/authn-orm` registers `DbRecoveryCodeStore` for it when the application has no store of its own, `@spinajs/authn-testing` has `MemoryRecoveryCodeStore` and `runRecoveryCodeStoreConformance`. `WebAuthnMfaStep` uses it. Stored codes, their format and the accepted input do not change.

Removed from `@spinajs/authn-webauthn`:

- `WebAuthnRecoveryCodeStore`, `MemoryWebAuthnRecoveryCodeStore` and, from `/db`, `DbWebAuthnRecoveryCodeStore`. A store of your own extends `RecoveryCodeStore`, implements `remove`, `replace` and `spend`, and is registered as `RecoveryCodeStore`.
- `newRecoveryCodeSet`, `showRecoveryCode` and `normaliseRecoveryCode`. Call `issue` and `redeem` of the store.

An application that registers its own WebAuthn credential and challenge stores and imports `@spinajs/authn-orm` without `@spinajs/authn-webauthn/db` now gets recovery codes at the WebAuthn enrolment.

A subclass of `DbMfaStore` that overrides the recovery code methods serves the TOTP step only. For the codes of the WebAuthn step extend `DbRecoveryCodeStore` and register the subclass as `DbRecoveryCodeStore`.
