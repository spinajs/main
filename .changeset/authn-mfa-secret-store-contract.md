---
'@spinajs/authn': minor
'@spinajs/authn-orm': major
'@spinajs/authn-totp': major
'@spinajs/authn-testing': major
---

`DbMfaStore` of `@spinajs/authn-orm` is the secret store of `TotpMfaStep` itself; the class `DbMfaSecretStore` that passed each call on to it is gone.

- Replace `import '@spinajs/authn-totp/db'` with `import '@spinajs/authn-orm'`. The entry `/db` no longer exists.
- `MfaSecretStore` and `MfaRecord` are in `@spinajs/authn/contracts`, no longer in `@spinajs/authn-totp` and `@spinajs/authn-orm`.
- A store that extended `DbMfaSecretStore` extends `DbMfaStore` and is registered as `DbMfaStore`.
- The import of `@spinajs/authn-orm`, also through `@spinajs/authn-webauthn/db`, registers `DbMfaStore` as `MfaSecretStore` only when the application has no `MfaSecretStore` yet. A store of your own stays in use, registered before or after that import. Register it in the root container; for a store of its own in a child container, register `TotpMfaStep` as `MfaStep` and the store in that child.
- `DbMfaStore.putPending` is `put`.
- `MfaSecretStore.confirm(id, step, expectedSecretEnc)` always compares the cipher text and confirms now. The date argument is gone, and so is the call without a cipher text, with which `DbMfaStore` confirmed whatever the row held.
- `MfaStorePort` of `@spinajs/authn-testing` extends `MfaSecretStore`; `MfaRecordPort` is gone.
- `@spinajs/authn-totp` no longer depends on `@spinajs/orm`, which it did not use. An application that imports `@spinajs/orm` and got it only this way lists it in its own `package.json`.
