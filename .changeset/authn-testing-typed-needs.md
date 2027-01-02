---
"@spinajs/authn-testing": major
---

The harness type of a rule case follows its `needs` for route builders and recovery codes too: `http.routes.<name>` and `mfa.recovery` make these members present. `routes(h)` returns the builders with the type of the harness, no longer all of them, so a case that forgets to list a builder does not compile. `auth(h, ...)` takes a harness that has `service` and `seedUser(h, ...)` one that has `seed`; a harness typed as `Harness` does not compile there. Use `HarnessWith<'service' | 'seed'>`.
