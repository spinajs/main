---
'@spinajs/authn': major
---

Removed: `isMfaStepNotListed` and `isMfaEnrolmentMismatch`. Use `instanceof` with `MfaStepNotListed` or
`MfaEnrolmentMismatch`, or `mfaEnrolmentRefusal`.

A registered strategy or MFA step without `verify` no longer fails the boot by name; TypeScript refuses such a class.

The `data.error` of an audit event names the class of an error whose `name` is only `Error`, and `null` for a thrown
`null`, where it was `Error` and `object`.
