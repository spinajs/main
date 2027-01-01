---
"@spinajs/authn": major
"@spinajs/authn-testing": major
---

`AuthnService.stepUp` verifies the code for every active session, also one at `aal2`. A step-up at `aal2` (`POST /auth/mfa/step-up`) counts in the `mfa` throttle, is audited as `mfa.verify`, and moves the session to a new id. `FakeAuthnService` does the same.

Breaking: after a step-up at `aal2`, use the session of the result, or the new cookie; a user enrolled in no step gets the login failure. `facts.mfa` names the step of the last step-up only.
