---
"@spinajs/authz": minor
"@spinajs/authz-ir": minor
---

`authz.principals.companions: 'refuse'` (at the root or in `authz.domains.<name>.principals.companions`; default `'allow'`, unchanged) denies, before any model runs, every principal that carries companions or acts for one that does, with the reason `companions_refused`. Checks, `checkMany`, `explain`, access plans, `summary` and `covers` answer alike. `Authorizer` takes it as `config.companions`. The policy IR records the setting as `principal.companions: 'refuse'`, absent otherwise, so the policy hash of a domain that keeps the default does not change.
