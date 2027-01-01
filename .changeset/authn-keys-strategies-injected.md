---
"@spinajs/authn-keys": major
---

`JwsAssertionStrategy`, `HttpSignatureStrategy` and `KeyChallengeStrategy` get everything from the container. Their constructor argument and the types `KeyStrategyDeps`, `JwsAssertionStrategyDeps`, `HttpSignatureStrategyDeps` and `KeyChallengeStrategyDeps` are gone, and `KeyStrategy` takes no type parameter. Code that built a strategy with `new` registers its own services and resolves the class. A subclass reads `this.Registry`, `this.Verifier` and `this.Secrets` in place of the getters `registry`, `verifier` and `secrets`.
