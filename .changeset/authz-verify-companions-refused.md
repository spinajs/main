---
"@spinajs/authz-verify": minor
---

An IR that records `principal.companions: 'refuse'` (the domain refuses companions, so the engine denies any principal that carries one) has `principal.type` decided by the bounded engine: it is the principal's own type, and the search covers each principal type a caveat names and one type none names. An ABAC policy with `principalTypes` is then decided instead of `unknown` (`AZV003`), so `authz:verify` exit codes change for such domains. A caveat that compares `principal.type` with a reference stays `unknown`.
