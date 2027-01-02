---
"@spinajs/authn": minor
"@spinajs/authn-keys": major
"@spinajs/authn-testing": major
---

The contract `KeyStore` is in `@spinajs/authn/contracts`, next to `KeyRegistry`, and `MemoryKeyStore` is in `@spinajs/authn-testing`. `@spinajs/authn-keys` exports neither. Change the import; the members are the same. `KeyStorePort` of `@spinajs/authn-testing` is gone: `runKeyStoreConformance` takes a factory of `KeyStore`, so a store that only had the same shape extends it now.

`@spinajs/authn/contracts` also gives `isCeiling` and `isPrincipalRef` of `@spinajs/principal`.
