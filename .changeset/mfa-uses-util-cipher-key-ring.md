---
"@spinajs/authn-orm": major
"@spinajs/authn-totp": major
---

TOTP secrets are encrypted with the `CipherKeyRing` of `@spinajs/util/crypto`. Stored rows still decrypt: the text format, the key ids and the binding to the identity and the step are unchanged, and there is nothing to migrate.

Removed from `@spinajs/authn-orm`: the entry `@spinajs/authn-orm/cipher` and `mfaKeyFrom`, `encryptMfaSecret`, `decryptMfaSecret`, `MfaKey`. Removed from `@spinajs/authn-totp`: `mfaKeyRingFrom`, `MfaKeyRing`, `MfaEncryptionKeyOptions`. Import `cipherKeyRingFrom`, `CipherKeyRing` and `CipherKeyOptions` from `@spinajs/util/crypto` instead:

- `mfaKeyRingFrom(options)` is `cipherKeyRingFrom(options, 'authn.mfa.encryptionKey')`, and `ring.current.keyId` is `ring.currentKeyId`.
- `ring.encrypt(identity, step, plain)` is ``ring.encrypt(`${identityKey(identity)}|${step}`, plain)`` and returns `{ enc, keyId }` in place of `{ secretEnc, keyId }`; `decrypt` takes the same context. The ring does not check the step: it must not contain `|`.
