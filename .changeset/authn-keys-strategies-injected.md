---
"@spinajs/authn-keys": major
---

`JwsAssertionStrategy`, `HttpSignatureStrategy` and `KeyChallengeStrategy` get everything from the container. Their constructor argument and the types `KeyStrategyDeps`, `JwsAssertionStrategyDeps`, `HttpSignatureStrategyDeps` and `KeyChallengeStrategyDeps` are gone, and `KeyStrategy` takes no type parameter. Code that built a strategy with `new` registers its own services and resolves the class. A subclass reads `this.Registry` and `this.Verifier` in place of the getters `registry` and `verifier`.
