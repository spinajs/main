---
"@spinajs/authn-http": major
---

`MfaSatisfied` and `PendingMfaEnrolment` get the `MfaPolicy` named by `authn.mfa.policy.service` injected, as `DefaultAuthnService` does, and `KeyPrincipalResolver` and `TokenPrincipalResolver` get the `AuthnService`.

`major`: an app with a route behind `MfaSatisfied` does not start when that name is not registered or names a service that is no `MfaPolicy` (`InvalidOption`); 3.x failed each request with the same error. A changed `authn.mfa.policy.service` needs a restart. A subclass of the two policies reads `this.Policy` in place of `this.Container` and `this.PolicyService`; a subclass of the two resolvers reads `this.Authn` in place of `this.Container`.
