---
"@spinajs/authz-replay": patch
---

`spinajs authz:replay` is a reader: it boots the ORM as a migration tool does and runs the pending-migration and table checks of an application's boot itself, so no part of its process records a `history_coverage` row, and the command itself writes nothing. It loads no store subpath by itself. A CLI process loads the files of `system.dirs.cli`, never the application's entry: put a file there that imports what the entry imports (the integration, the store subpaths the application uses, its `@AccessResource` models, its ORM driver), and run `spinajs build` again under a manifest. A relation that no part of a process replays is a gap that names its store, column or ancestry and the import the process lacks, in the command and in `GET /authz/decisions/:id/explain`.
