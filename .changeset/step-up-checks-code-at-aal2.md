---
"@spinajs/authn": minor
"@spinajs/authn-testing": minor
---

`AuthnService.stepUp` checks the code of a session that is already at `aal2`. Such a session used to succeed with any code, uncounted and unaudited. A step-up at `aal2` (`POST /auth/mfa/step-up`) now needs a valid code, counts in the `mfa` throttle, is audited as `mfa.verify`, and moves the session to a new id: use the session of the result, or the new cookie. `FakeAuthnService` does the same.
