---
'@spinajs/authn-totp': major
---

`TotpMfaStep` gets its secret store and identity store by injection only and reads its key and options from the configuration. Its constructor argument and the type `TotpMfaStepDeps` are gone. A test that built `new TotpMfaStep({ store, keys, options, identities })` boots an app instead: `createTestApp` of `@spinajs/testing` with `authn.mfa.encryptionKey` and `authn.mfa.totp` in `config` and the store registered as `MfaSecretStore`.
