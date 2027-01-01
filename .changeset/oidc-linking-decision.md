---
"@spinajs/authn-oidc": major
"@spinajs/authn-testing": patch
---

The core alone decides which account an OIDC sign-in belongs to. `OidcStrategy` no longer repeats that decision before the core makes it. A first sign-in links by verified email, or creates an account, only with both the global switch (`authn.linking`) and the switch of the provider on, as before.

What you can notice:

- `authn.login.identified` hooks and `IdentityStore.provision()` get the `emailVerified` flag the provider sent. Until now it was `false` while `linking.byVerifiedEmail` of the provider was off.
- A link or identity store that fails during an OIDC sign-in is audited as `store_error`, not as `strategy_error`.

Removed: the interface `OidcStrategyDeps` and the property `OidcProviders.linking`. The constructor is `new OidcStrategy(provider)`.

`FakeAuthnService` of `@spinajs/authn-testing` links by verified email only to an identity whose stored email equals it, as the real service does. Before, a matching login name was enough.
