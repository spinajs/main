---
"@spinajs/authn-keys": minor
---

New entry point `@spinajs/authn-keys/signer` for a client that only signs: `LocalJwsSigner`, `PrivateJwk`, `assertionIssuer`, `thumbprint` and `signChallenge`, without loading the ORM or the configuration. The package root still exports all of them.
