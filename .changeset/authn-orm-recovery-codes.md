---
'@spinajs/authn-orm': minor
'@spinajs/authn-totp': patch
---

`@spinajs/authn-orm/recovery-codes` exports `newRecoveryCodeSet`, `showRecoveryCode` and `normaliseRecoveryCode`, the one recovery-code format of the shared `authn_recovery_code` set. `TotpMfaStep` uses it instead of its own copy; the codes, their display form and the accepted input do not change.
