---
"@spinajs/cache-orm": minor
"@spinajs/compiler": patch
---

The service `CachedModelInvalidator` drops the cached entries of a write the ORM cannot see (raw SQL, another application, a trigger). `model(Model)` drops every entry that read the table, `row(Model, key, partitions?)` the entries of one row. Inside a transaction they apply after its commit.

```ts
@Autoinject(CachedModelInvalidator)
protected Invalidator: CachedModelInvalidator;

await this.Invalidator.model(Product);
await this.Invalidator.row(Product, 7, { CategoryId: 3 });
```

The warning `CACHE003` of `spinajs doctor` names it.
