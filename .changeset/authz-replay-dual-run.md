---
"@spinajs/authz-replay": patch
---

Tests only: the replay over the `authz-state` trail is checked against the changelog replay (`DbDecisionReplay` of `@spinajs/authz-orm/replay`), on sqlite and Postgres, and the P4 property runs over the trail.
