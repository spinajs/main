---
"@spinajs/authn-testing": major
---

Behaviour cases that repeated another check are removed. `A14` and `A15` no longer repeat `runTokenServiceConformance`: run that suite over your own `TokenService`, because a missing or past expiry, revocation, expiry and `revokeAllFor` are checked only there now. It also checks the limits of an agent token, and that an expiry is measured against `ctx.now`. The facet `A19/oidc` is gone; the tests of `@spinajs/authn-oidc` check the same. With an OIDC login of your own, test that a linked subject signs in and an unlinked one is refused. One case each of `A02`, `A05` and `A10` is gone, where another case of the kit checks the same rule.
