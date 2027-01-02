---
"@spinajs/authn-testing": minor
---

`sessionKitHarness(service, factory)` builds the harness that `runSessionIssuerConformance()` needs from a session store: the factory gets the `authn.session` configuration of a case and answers with the issuer, the raw storage and the cleanup.
