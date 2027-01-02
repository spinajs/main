---
"@spinajs/authz": minor
"@spinajs/authz-http": minor
"@spinajs/authz-replay": minor
---

The error of a decision replay past its concurrency is `DecisionReplayBusy` of `@spinajs/authz`; `@spinajs/replay` keeps `ReplayBusy` for its own service. The answer of the decisions route (429 `replay_busy`) stays the same. **Breaking** for code written against an earlier build of v4: `ReplayBusy` imported from `@spinajs/authz` is now `DecisionReplayBusy`.
