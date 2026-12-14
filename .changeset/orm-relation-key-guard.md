---
'@spinajs/orm': patch
---

The belongs-to key check of `insert()`, `update()`, `archive()` and the static `insert()` runs as the first middleware of the statement. An `update()` that sends no statement is no longer refused, and a refused write leaves `@UpdatedAt`, versions and the keys a static `insert()` generated as they were.
