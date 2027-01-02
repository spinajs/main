---
"@spinajs/authn-testing": patch
---

`runSecretStoreConformance` and rule A11 check that one chosen value can be live for several identities and purposes at once. A `SecretStore` with a unique hash of the bare value fails the new case.
