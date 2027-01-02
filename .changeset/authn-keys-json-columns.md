---
"@spinajs/authn-keys": major
---

`OrmKeyStore.insert` inserts the key and answers `duplicate` for a `UniqueViolation`. It no longer asks the database before and after. Inside a transaction of your own on PostgreSQL, a duplicate now leaves the transaction aborted.

`AuthnKey.jwk` and `AuthnKey.scope` are JSON columns: the model holds the value, not its text. `encodeCeiling` and `decodeCeiling` are gone; the text in the table stays the same.

A key whose `scope` or `jwk` cannot be read is listed and reads as expired, with a warning. Before, reading it threw. A `scope` written by hand with an unknown field, or with an `expiresAt` that is not an ISO 8601 instant with a zone, makes the key unusable too.
