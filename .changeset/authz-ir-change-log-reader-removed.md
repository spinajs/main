---
"@spinajs/authz-ir": minor
"@spinajs/authz-replay": patch
---

The change log reader of `@spinajs/authz-ir` is gone: replay decisions with `@spinajs/authz-replay`, which reads history through `@spinajs/replay`. **Breaking** for code written against an earlier build of v4:

- `stateAt`, `coverageGap`, `sameImage`, `ReplayHistory` and `ReplayBudgetExceeded` are exports of `@spinajs/replay`.
- `MemoryChangeLog` and `ChangeLogRead`: a test uses `MemoryChangeReader` of `@spinajs/replay/testing`.
- `changeLogReplay` and `changeLogKeyState`: pass `trailReplay(reader, layouts)` of `@spinajs/authz-replay` as the history ports of `replayDecision`.
- The DI tokens `HistoryContributors`, `StoredPolicySplicers` and `AttributeHistoryContributors`: register under `RowContributors`, `RowSplicers` and `RowAttributeContributors` of `@spinajs/authz-replay`. The interfaces beside them stay.
