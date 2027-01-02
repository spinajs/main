---
'@spinajs/authn': major
'@spinajs/authn-http': patch
---

New service `SessionPrincipals`: `principalOf(session, ctx)` answers whom a request of a session acts as, narrowed by its role switch. It also ends every session of an identity that is missing, deleted, banned or inactive, which `SessionPrincipalResolver` of `@spinajs/authn-http` did before.

- `AuthnImpersonationService.principalOf` answers impersonations only: `null` for a session that impersonates nobody, and it takes a restored `Session`. Ask `SessionPrincipals.principalOf` for the principal of a session or a handle.
- `SessionIssuer.restore` must answer a `Session`, as its type says. An issuer of your own builds it with `resolveSession`, as `DefaultSessionIssuer` does.
- Removed: `AuthnImpersonationService.endFor(identity, { except })`. Call `SessionIssuer.revokeAll(identity, { includeImpersonations: true, except })`.
- A subclass of `AuthnImpersonationService` has no `Container` any more. A subclass of `SessionPrincipalResolver` that overrides `endRefused` extends `SessionPrincipals`.
