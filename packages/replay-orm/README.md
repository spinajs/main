# `@spinajs/replay-orm`

The ORM state source of `@spinajs/replay`: the state of registered models at an instant, rebuilt from their current rows and their row history (`@spinajs/orm-history`).

- `registerReplayState(Model, options?)` tracks a model with `registerHistory` and makes its entity readable by replay; `declareReplayState(Model, { entity, trail })` does the second for a model tracked elsewhere, and its `entity` and `trail` must be the ones the model is tracked under (the history is read from the model's own trail, the coverage from the declared one). One model per entity.
- `HistoryChangeReader` is the `ChangeReader` of `ReplayHistory` over that history: one entity per read, pages of at most 1000 entries, the coverage of `HistoryCoverage`. It also reads the current rows in the form of an entry's `after`.
- A read inside a transaction is refused with `ReplayReadInTransaction`.
- An entity has no coverage, so every key of it is a gap, when its trail is not kept in a table (a shipping trail is read from an archive behind the writes) or masks, omits or hashes a path of the event payload.
- A model tracked in column mode, or with `exclude` columns or `@Hidden()` columns (unless `hidden: 'record'`), is replayed from its recorded columns: an image has no member for any other column, and a replayer must not read one.
