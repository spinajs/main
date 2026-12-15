---
"@spinajs/principal": patch
"@spinajs/authn": minor
"@spinajs/authn-token": minor
"@spinajs/tenancy-http": major
---

An API token is bound to the tenant scope it is created in: `rbac_access_tokens` gains `Tenant` (migration `AuthnTokenTenant_2026_12_15_00_00_00`), `TokenRecord.tenant` answers it, and `TokenStrategy` passes it on as the new `StrategyOutcome.tenant`, which `DefaultAuthnService` copies into `AuthnFacts.tenant` of a per-request success. `@spinajs/tenancy-http` refuses inside a tenant a token bound to another tenant or to all tenants, on routes, socket handshakes and recovered sockets; a token bound to none is not checked. BREAKING: `assertSessionTenant` is renamed `assertCredentialTenant` and also checks per-request credentials.
