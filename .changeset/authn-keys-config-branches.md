---
"@spinajs/authn-keys": major
---

Each service reads its own part of `authn.keys` through `@Config`. `keysOptionsOf` and the types `KeysOptions` and `KeysConfig` are gone, and so is the getter `options` of `DefaultKeyRegistry` and `KeyStrategy`. A subclass of `JwsAssertionStrategy` or `HttpSignatureStrategy` finds `authn.keys.assertion` or `authn.keys.httpSignature` in `this.Options`. For the audience a challenge names, with the fallback to `authn.keys.assertion.audience`, read `audience` of `KeyChallengeService`.
