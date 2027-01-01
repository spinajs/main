---
'@spinajs/authn-totp': major
---

`TotpMfaStep` keeps its recovery codes in the `RecoveryCodeStore` of `@spinajs/authn/contracts`, the same store as the WebAuthn step, and no longer calls the recovery code methods of `MfaSecretStore`. With `import '@spinajs/authn-orm'` nothing changes: stored codes stay valid.

- An application with a `MfaSecretStore` of its own that does not import `@spinajs/authn-orm` registers a `RecoveryCodeStore` too. Without one every call of the step throws, as without a secret store.
- A `MfaSecretStore` or a subclass of `DbMfaStore` that keeps recovery codes or does more when a code is used moves that code to a `RecoveryCodeStore`, or to a subclass of `DbRecoveryCodeStore`. Codes that an own store holds do not move by themselves: ask those users to regenerate them.
- A test that registers `MemoryMfaSecretStore` also registers `MemoryRecoveryCodeStore` of `@spinajs/authn-testing` as `RecoveryCodeStore`.
