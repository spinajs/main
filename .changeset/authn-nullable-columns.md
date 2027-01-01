---
"@spinajs/authn-orm": major
"@spinajs/authn-webauthn": major
---

The models name their nullable columns: `AuthnMfa.confirmed_at`, `AuthnIdentity.last_used_at`, `AuthnSecret.used_at`, `AuthnRecoveryCode.used_at` and `AuthnWebauthnCredential.last_used_at` are `DateTime | null` instead of an optional `DateTime`. `AuthnIdentity.email`, `AuthnIdentity.attributes`, `AuthnWebauthnCredential.aaguid`, `AuthnWebauthnCredential.name` and `AuthnWebauthnChallenge.identity` are `string | null` and no longer optional. `AuthnMfa.last_step` and `AuthnWebauthnCredential.counter` are a `number` on every driver, and `AuthnWebauthnCredential.transports` is the list itself instead of its JSON text. The stored values do not change, and there is no migration.
