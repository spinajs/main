---
'@spinajs/authn': major
'@spinajs/authn-orm': major
'@spinajs/authn-testing': major
'@spinajs/authn-totp': major
---

`MfaSecretStore` holds MFA secrets only. `RecoveryCodeStore` of `@spinajs/authn/contracts` is the one place for recovery codes, and it makes and reads them itself.

Removed:

- `replaceRecoveryCodes`, `redeemRecoveryCode`, `countRecoveryCodes` and `removeRecoveryCodes` of `MfaSecretStore`, `DbMfaStore` and `MemoryMfaSecretStore`. Call `issue`, `redeem` and `remove` of `RecoveryCodeStore`. To count the unused codes, query `AuthnRecoveryCode` of `@spinajs/authn-orm`; `docs/authn-totp/04-recovery-codes.md` has the sample.
- `MemoryMfaSecretStore.recoveryCodeHashes`. `MemoryRecoveryCodeStore` of `@spinajs/authn-testing` has `hashes`.
- The recovery code cases and the `dump` option of `runMfaStoreConformance`. Run `runRecoveryCodeStoreConformance` on a `RecoveryCodeStore` of your own.
