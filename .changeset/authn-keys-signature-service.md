---
"@spinajs/authn-keys": major
---

`KeySignatures` checks the signatures of public keys. `StrictJwsVerifier`, the key strategies and `KeyChallengeService` have it injected as `Signatures`. The functions it replaces are gone:

- `verifySignature(key, data, signature)` is `verify(key, data, signature)` of the service. It returns `null` for a key that does not pass `checkPublicJwk`, and `false` for a wrong signature.
- `publicKeyObject(key)` has no replacement; `checkPublicJwk` checks a key.
- `dummyVerify(alg, data, signature)` is `verifyNothing(alg, data, signature)`.

`new StrictJwsVerifier()` has no `KeySignatures` and fails on the first token. Resolve it: `await DI.resolve(JwsVerifier)`.
