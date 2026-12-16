---
"@spinajs/authz-ir": minor
"@spinajs/authz-replay": patch
---

`HistoryContributor.derived` answers a relation that follows from an object's id alone, with no history and no coverage; `HistoricalTupleSource` reads it before the history, and an id the contributor cannot read is a gap. `@spinajs/authz-replay/fs` derives the parent of a file or a directory from its path (`ancestor` via `fs`, declared by `@spinajs/authz-fs`), so a file decision by a role held at a directory or a filesystem replays `faithful` instead of `unreplayable`, and a deny by such a deny role replays `deny`.
