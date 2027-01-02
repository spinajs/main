---
"@spinajs/authn-keys": major
---

`DefaultKeyRegistry` gets everything from the container. Its constructor argument and the type `DefaultKeyRegistryDeps` are gone. Code that built a registry with `new DefaultKeyRegistry({ store, secrets, ... })` registers its own `KeyStore`, `SecretStore` or `AuthnThrottle` and resolves `KeyRegistry`. A subclass reads `this.Store`, `this.Secrets`, `this.Throttle` and `this.Bus`; the getters `secrets`, `throttle` and `bus` and the method `runHooked` are gone.
