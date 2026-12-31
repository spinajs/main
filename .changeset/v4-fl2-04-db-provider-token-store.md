---
"@spinajs/authn-orm": patch
"@spinajs/authn": patch
"@spinajs/authn-testing": patch
---

Adds `DbProviderTokenStore`, the `ProviderTokenStore` of `@spinajs/authn` over the new table `authn_provider_token` (migration `AuthnProviderToken_2026_12_19_00_00_00`): OAuth refresh and access tokens encrypted at rest under `authn.providerTokens.encryptionKey`, with compare-and-set writes on a row version. A new row starts at a random version, so a write that still holds a version read before a `remove` matches the re-created row only with a probability of about 2^-30.

Upgrade: run `npx spinajs migrate-up` once. Until the new migration is applied, `Orm.resolve()` refuses to start with `db.MigrationCheck: 'fail'` (the default), and `db.StrictTableCheck` requires `authn_provider_token` in every app that imports `@spinajs/authn-orm`.

The `ProviderTokenStore` contract now states its input rules: a provider of 1 to 64 characters without `|`, a subject of 1 to 255, tokens `null` or non-empty, RFC 6749 scope-tokens (non-empty, no white space), a revoke reason of 1 to 64. Every store refuses anything else with `InvalidArgument`. `MemoryProviderTokenStore` now refuses the same inputs, and `runProviderTokenStoreConformance` checks the refusals.
