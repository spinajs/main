---
"@spinajs/authn-oidc": major
---

An OIDC provider in `authn.strategies` names the service `OidcStrategy`:

```js
// before
strategies: [{ name: 'oidc:corp', service: 'oidc:corp' }]
// after
strategies: [{ name: 'oidc:corp', service: 'OidcStrategy' }]
```

The old line stops the start, with the registered names in the error. `name` stays `oidc:<provider>`, as it is stored with the links of the users, so no data changes. An entry for a provider that is not in `authn.oidc.providers` stops the start too.

Removed: `OidcBootstrapper`, `registerOidcStrategies`, `providerNamesOf` and `OidcStrategy.verifyLink()`. `OidcProviders.strategy(name)` and `strategies()` are now `provider(name)` and `providers()`, which give the `OidcProvider`. The constructor of `OidcStrategy` takes the entry.
