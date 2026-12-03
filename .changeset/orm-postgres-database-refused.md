---
"@spinajs/orm-postgres": major
---

`.database(name)` on PostgreSQL (and the schema argument of `insert().into(table, schema)`) throws `NotSupported` when `name` is not the connection's own `Database`. It was dropped without a word, so a select, insert, update, delete or sub-select that named another schema ran against the table of the same name in the connection's `search_path` (usually `public`). A query that ran against `public` before now throws: choose the schema with the connection's `Options.Schema`. Model queries are unchanged.
