---
"@spinajs/authn-http": major
---

`MfaSatisfied` and `PendingMfaEnrolment` get the `MfaPolicy` named by `authn.mfa.policy.service` injected, as `DefaultAuthnService` does, and the three principal resolvers get their services.

`major`: an app with a route behind `MfaSatisfied` does not start when that name is not registered or names a service that is no `MfaPolicy` (`InvalidOption`); 3.x failed each request with the same error. `DefaultMfaPolicy` is built at the start too, so an entry of `authn.mfa.steps` whose service is not registered, and `forceForRoles` without a `RoleSource` or `PrincipalFactory`, stop the start of such an app as well. `DI.resolve()` of one of the two policies gives a promise. A changed `authn.mfa.policy.service` needs a restart. A subclass of the two policies reads `this.Policy` in place of `this.Container` and `this.PolicyService`; a subclass of `KeyPrincipalResolver` or `TokenPrincipalResolver` reads `this.Authn` in place of `this.Container`.
