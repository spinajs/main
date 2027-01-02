---
"@spinajs/authn-orm": patch
---

`DbSecretStore` stores a chosen value (`SecretStore.issue(identity, purpose, ttlSeconds, value)`) as a hash of identity, purpose and value. Before, the plain hash of the value met the unique index as soon as two identities or purposes held the same one, so no emailed code could be issued with the database store. Random secrets keep their hash and rows already stored still redeem; no migration is needed.
