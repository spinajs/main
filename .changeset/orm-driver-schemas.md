---
"@spinajs/orm": minor
"@spinajs/orm-postgres": minor
"@spinajs/orm-pglite": minor
---

`OrmDriver` gains `schemas()`, the schemas a connection reads in lookup order, and `optionsForSchemas(schemas, options = this.Options)`, a copy of the options changed so that a connection of the driver reads `schemas` in that order. The PostgreSQL driver answers from `Options.Schema` (`['public']` when it names none) and writes the list form of `Options.Schema`, keeping the other options. PGlite inherits both and throws `NotSupported` for options without `Options.Shared`: an instance of its own cannot be opened a second time. The MySQL, MSSQL and SQLite drivers throw `NotSupported` from both. `@spinajs/orm-pglite` now depends on `@spinajs/exceptions`.
