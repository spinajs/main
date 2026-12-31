---
"@spinajs/configuration-db-source": minor
---

A row of the `configuration` table whose text cannot be read as its `Type`, such as malformed JSON in a `json` or `manyOf` row, no longer stops the boot. The source logs its slug, scope and type, skips it and loads the other rows, as it does for a row a schema refuses. The option keeps the value of the config files or the schema default until the row is corrected and the configuration is loaded again, or, for a watched row, until the next poll.

A `string` row that holds a reference such as `aws-secrets://` is not covered: `Configuration` loads references after all sources, and still refuses a load in which one of them fails.
