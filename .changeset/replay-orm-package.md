---
"@spinajs/replay-orm": minor
---

New package `@spinajs/replay-orm`: `registerReplayState` and `declareReplayState` make a model's row history readable by replay, and `HistoryChangeReader` reads it as the changes `ReplayHistory` scans, one entity at a time, with the coverage of `HistoryCoverage`. A read inside a transaction is refused with `ReplayReadInTransaction`.
