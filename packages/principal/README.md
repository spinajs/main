# `@spinajs/principal`

Principal contracts shared by authentication and authorization: `Principal`, `PrincipalRef`, `ResourceRef`,
`Ceiling`, `AuthnFacts`, the `SYSTEM` and `UNATTENDED` singletons, the `principalKey` and `ceilingHash` helpers
and the guards `isPrincipal`, `isPrincipalRef`, `isResourceRef`, `isCeiling` and `isAuthnFacts` for a value read
from an untyped place, such as the store of a request. `TenantContext` tells which tenant the running code is in; it is the only service
contract here, and `@spinajs/tenancy` registers it. The package has no dependencies, so `@spinajs/authz` builds on it
without `@spinajs/authn`. `@spinajs/authn/contracts` re-exports the contract types, the singletons, `principalKey`,
`sameRef` and `ceilingHash`, with the same runtime identity.
