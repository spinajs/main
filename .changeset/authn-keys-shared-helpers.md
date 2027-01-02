---
"@spinajs/authn-keys": major
---

The package uses the shared helpers in place of its own copies. Gone from it, with what replaces each:

- `isValidKid(kid)`: `isValidField(kidField, kid)` of `@spinajs/authn/schemas`.
- `encodePrincipalRef` and `decodePrincipalRef`: `principalKey` and `parsePrincipalKey` of `@spinajs/authn/contracts`.
- `KEY_ALGORITHMS`: `checkPublicJwk(input)` without a second argument takes both algorithms.

Thumbprints, challenge ids and the text in `authn_key.created_by` stay the same.

`authn:key-add --expires` now refuses a day that does not exist, such as 30 February, and an offset without a colon, such as `+0100`.

`KEY_OWNER_TYPES` is a new export: the owner types a key can have, `user`, `service` and `agent`.
