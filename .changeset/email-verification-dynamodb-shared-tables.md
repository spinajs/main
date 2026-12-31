---
"@spinajs/email-verification-dynamodb": major
---

The store creates its table through the new `@spinajs/dynamodb` package. Before, a boot waited up to two minutes and then failed when the table was only being changed, for example its capacity. It also failed when the role may not read the TTL setting; now the store logs a warning and boots.

**Breaking: the protected methods `ensureTable`, `createTable` and `enableTtl` are gone.** A subclass that overrides one of them still compiles, unless `noImplicitOverride` is on, but the store never calls it. Create such a table with infrastructure code and set `emailVerification.dynamodb.createTable` to `false`:

```ts
// Before
class TaggedStore extends DynamoDbEmailVerificationStore {
  protected async createTable() { /* CreateTableCommand with tags */ }
}

// After: the table comes from your template
emailVerification: { dynamodb: { table: 'shop-email-verification', createTable: false } }
```

**Breaking: the exports `CHUNK_BYTES`, `INDEX_PK` and `chunkByBytes` are gone.** They describe how the store splits a list over items, and nothing outside the store needs them.

Warnings about the table now come from the logger `dynamodb`, not `email-verification`.
