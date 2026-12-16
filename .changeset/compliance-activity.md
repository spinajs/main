---
"@spinajs/compliance": minor
---

Activity sections of the evidence bundle: `personal-reads` (read events by subject type and actor type), `deletions` (row deletes and every erasure record), `denials` (the decision log's summary and first denied decisions, through `DecisionLogReader`), `security` (security events by action and outcome) and `integrity` (`verify()` of every sealed trail). `collectEvidence` takes `{ scope: 'all' | 'current' }`: `all` (default) reads every tenant's records with `allScopes`, `current` the records of the scope it runs in. `@spinajs/audit` is an optional peer.
