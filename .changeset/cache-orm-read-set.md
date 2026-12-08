---
"@spinajs/cache-orm": minor
---

New package `@spinajs/cache-orm`. Importing it adds three select builder methods: `readSet(options?)` describes what the select reads (per table `row`, `part` or `any`, and `opaque` when that cannot be told), `cacheTags(options?)` gives the tags a cached result carries, and `cacheKey()` the key of a cached result (connection, compiled statement, bindings and session settings in scope). `tagValue()` and `rowTagKey()` give a column value and a primary key the one text a tag uses.
