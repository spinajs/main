---
"@spinajs/authn-oidc": major
---

`OidcLogin` is a service. Inject it, or resolve it from the container, in place of `new OidcLogin({...})`; it reads its providers, sessions, link store, log and the `authn.session.cookie` setting itself. `OidcLoginDeps` is gone. An app that serves the routes on paths of its own registers a subclass that overrides `callbackPath()`. `OidcRequest.query` is typed as the route's checked query; `OidcLogin` no longer caps the length of the callback parameters, which the route's schema does.

An app that loads the OIDC routes but whose `AuthnService` cannot be built, for example without an `IdentityStore`, no longer starts. Before, it started and the login routes answered 500. Register an `IdentityStore` (`@spinajs/users` has one), or do not load the package.
