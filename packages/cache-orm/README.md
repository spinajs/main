# `@spinajs/cache-orm`

The query cache of the SpinaJS ORM. Importing the package adds four methods to select builders:

- `cache(options)`: caches the rows of the select in `@spinajs/cache`, keyed by its compiled statement and tagged by what it reads.
- `readSet(options?)`: the tables a select reads and how narrowly (`row`, `part`, `any`), or `opaque`.
- `cacheTags(options?)`: the tags a cached result of the select carries.
- `cacheKey()`: the key of a cached result (connection, compiled statement, bindings, session settings), as the builder
  stands; `.cache()` keys its entry after the query middlewares ran, so a filter they add changes it.

`tagValue()` and `rowTagKey()` give a column value and a primary key the one text a tag uses. See
`docs/cache-orm/README.md`.

A select is cached when it calls `.cache({ ttl })` or when its model declares a `ttl` with `@Cacheable`; every write the ORM makes to a model declared `@Cacheable` invalidates the entries that read the rows it changed, or every entry of the table when the rows are not known, after its transaction commits.
