---
"@spinajs/orm": major
---

Query builders have a property `Context`: a plain object, typed by the interface `BuilderContext`, in which a package keeps what it declared on the query. A package adds its member with module augmentation and reads and writes it in place. `SelectQueryBuilder.clone()` gives the copy its own `Context` with the same members, so the pages of a keyset stream, the loads of a to-many relation and the copies a statement makes of its sub-queries have them, and so does the probe `paginate()` runs to judge a refused cursor; a builder merged into another one hands nothing over. `IBuilder` and `IRelationSyncStatement` gain the member. Breaking: `relationSyncOf(query)` is removed; read `query.Context.relationSync` instead (type `RelationSyncOrigin`, `this.Context.relationSync` in a `sync()` callback), which a clone of such a statement now carries too.
