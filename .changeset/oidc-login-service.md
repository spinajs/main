---
"@spinajs/authn-oidc": major
---

`OidcLogin` is a service. Inject it, or resolve it from the container, in place of `new OidcLogin({...})`; it reads its providers, sessions, link store, log and the `authn.session.cookie` setting itself. `OidcLoginDeps` is gone. An app that serves the routes on paths of its own registers a subclass that overrides `callbackPath()`. `OidcRequest.query` is typed as the route's checked query; `OidcLogin` no longer caps the length of the callback parameters, which the route's schema does.
