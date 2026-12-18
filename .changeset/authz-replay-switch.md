---
"@spinajs/authz-replay": minor
---

`AuthzDecisionReplay` is registered as the `DecisionReplay` of `@spinajs/authz`, after lane L's `DbDecisionReplay` in any import order, so the decisions route replays from the `authz-state` trail. The README lists the `db.WriteCapture.Required` tables of each subpath and what differs from lane L's replay.
