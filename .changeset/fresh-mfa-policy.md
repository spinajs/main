---
"@spinajs/principal": minor
"@spinajs/authn": minor
"@spinajs/authn-session": minor
"@spinajs/authn-webauthn": minor
"@spinajs/authn-testing": minor
"@spinajs/authn-http": minor
"@spinajs/users": minor
---

A route can ask for a recent second factor. `AuthnFacts.mfaAt` holds the time a second factor was last verified: an MFA step at login or at a step-up, or a passkey login that verified the user; `isMfaFresh(facts, now, maxAgeSeconds)` tests it, and `@Policy(FreshMfa)` or `@Policy(FreshMfa, 60)` guards a route with it, answering 403 `fresh_mfa_required`. Sessions stored before this release, and logins through an external provider, have no `mfaAt` and must step up first. A strategy that sees a second factor itself reports the time as `mfaAt` of its outcome, and `FakeAuthnService` keeps that `mfaAt` and the outcome's `assurance`.

A `SessionIssuer` outside this repository has to store `mfaAt` in `issue`, `elevate` and `reissue` and return it in `facts`; until it does, no session passes `FreshMfa`.
