---
'@spinajs/authn': major
'@spinajs/authn-http': patch
---

`MfaPolicy.enrolledSteps(id)` gives the names of the steps an identity is enrolled in. A custom policy must extend `MfaPolicy`; an object that only looks like one no longer works.

`DefaultMfaPolicy` gets its `MfaEnrolments` sources when it resolves, not at each login, so a source must be registered before the authn services resolve. One that cannot be built now fails the boot.

Removed: `MFA_POLICY_SERVICE` and the getters `force`, `methods` and `forceForRoles` of `DefaultMfaPolicy`. Inject the policy with `@AutoinjectNamedService('authn.mfa.policy.service', MfaPolicy)` and read the settings from `authn.mfa.policy`.
