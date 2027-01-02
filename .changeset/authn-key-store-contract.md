---
"@spinajs/authn": minor
"@spinajs/authn-keys": major
"@spinajs/authn-testing": major
---

The contract `KeyStore` is in `@spinajs/authn/contracts`, next to `KeyRegistry`, and `MemoryKeyStore` is in `@spinajs/authn-testing`. `@spinajs/authn-keys` exports neither. Change the import; the members are the same.

`MemoryKeyStore` is for tests only now. An app or tool of one process that kept its keys in it uses `OrmKeyStore` on a SQLite connection, or a `KeyStore` of its own.

`KeyStorePort` of `@spinajs/authn-testing` is gone: `runKeyStoreConformance` takes a factory of `KeyStore`, so a store that only had the same shape extends it now.

`@spinajs/authn/contracts` also gives `isCeiling` and `isPrincipalRef` of `@spinajs/principal`.
