---
"@spinajs/principal": minor
"@spinajs/authn": minor
"@spinajs/authn-session": minor
"@spinajs/authn-testing": minor
"@spinajs/authn-http": minor
"@spinajs/users": minor
---

A route can ask for a recent second factor. `AuthnFacts.mfaAt` holds the time an MFA step was last verified, at login or at a step-up; `isMfaFresh(facts, now, maxAgeSeconds)` tests it, and `@Policy(FreshMfa)` or `@Policy(FreshMfa, 60)` guards a route with it, answering 403 `fresh_mfa_required`. Sessions stored before this release, and sessions that reached `aal2` without an MFA step (a passkey login, an external provider), have no `mfaAt` and must step up first.

A `SessionIssuer` outside this repository has to store `mfaAt` in `elevate` and `reissue` and return it in `facts`; until it does, no session passes `FreshMfa`.
