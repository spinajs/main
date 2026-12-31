---
"@spinajs/authn-testing": minor
---

Rule A08 has two new cases in the facet `A08/store`: `revokeAll` ends a session that rotates, or is elevated after its second factor, at the same moment. `runSessionIssuerConformance` runs them.

A session issuer or store of your own that runs the suite can start to fail here. Then a session that gets a new id while `revokeAll` runs stays live: look for a `deleteBySubject` that reads the sessions page by page and stops after the first read that finds nothing, or a `rotate` or `elevate` that keeps the new session although the old one was already gone.
