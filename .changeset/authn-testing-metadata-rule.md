---
"@spinajs/authn-testing": major
---

The behaviour rule A12 (reserved metadata keys), the facet kinds `api` and `identity`, and the ports `metadata` and `identityMeta` with their types `MetadataPort`, `MetadataActor` and `IdentityMetaPort` are removed: only `@spinajs/users` and `@spinajs/users-http` have identity metadata, and their tests check it.
