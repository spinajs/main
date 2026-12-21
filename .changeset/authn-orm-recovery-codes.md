---
'@spinajs/authn-orm': minor
'@spinajs/authn-totp': patch
'@spinajs/authn-webauthn': patch
---

`@spinajs/authn-orm/recovery-codes` exports `newRecoveryCodeSet`, `showRecoveryCode` and `normaliseRecoveryCode`, the one recovery-code format of the shared `authn_recovery_code` set. `TotpMfaStep` and `WebAuthnMfaStep` use it instead of their own copies; the codes, their display form and the accepted input do not change. `@spinajs/authn-webauthn` still exports the three functions.
