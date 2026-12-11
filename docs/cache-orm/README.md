# `@spinajs/cache-orm`

The query cache of the ORM. `@spinajs/orm` caches nothing; it has the seams a query cache plugs into (see
[Query result cache seams](../orm/27-query-result-cache.md)). This package builds on them and on
[`@spinajs/cache`](../cache/README.md).

```ts
import '@spinajs/cache-orm';

const reads = Invoice.where('customer_id', 5).readSet();
const tags = Invoice.where('customer_id', 5).cacheTags();
const key = await Invoice.where('customer_id', 5).cacheKey();
```

| Page | What it covers |
|---|---|
| [Reads](01-reads.md) | `.cache()`, its keys and tags, what is refused and what a failure does; `readSet()`, `cacheTags()` and `cacheKey()` on select builders; declaring a model cacheable (`@Cacheable`) and the `cache.orm` settings; what a read set cannot see; the text of a value in a tag (`tagValue`, `rowTagKey`) |

Import the package before the Orm boots: the Orm installs the builder methods of the extensions registered when it
resolves.
