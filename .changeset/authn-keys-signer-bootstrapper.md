---
"@spinajs/authn-keys": major
---

`AuthnKeysSignerBootstrapper` registers the signer of `authn.keys.signer` itself: `registerJwsSigner` and the type `SignerConfig` are gone. An application changes nothing, because the bootstrapper runs at its start. Code that called `registerJwsSigner(container)` resolves `AuthnKeysSignerBootstrapper` from that container and calls `bootstrap()`.
