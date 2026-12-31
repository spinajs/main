# Relations

Relations link models to each other: a belongs-to reference, a one-to-many list, a many-to-many list through a junction table, or a custom query. Declare them with decorators on model properties, load them with `populate()`, filter by them with `whereExist()`, and change them through relation objects.

## How it works

Eager loading with `populate()`:

1. `SelectQueryBuilder.populate(relation, callback?)` normalizes its argument. A dotted path (`'Lines.Product'`) populates the first segment and nests the rest. An array populates each entry. A model class finds the relation whose `TargetModel` is that class. `null` or `undefined` does nothing. An object populates each of its keys; a non-null value is populated on the outer query, not inside that relation, so nest with a dotted path instead.
2. `SelectQueryBuilder._getRelationInstance()` looks the name up in the model descriptor, case-insensitively, and creates one relation object per name. It throws `InvalidArgument` (`Relation <name> not exists in model ...`) for an unknown name. The class depends on the descriptor:
   - `Recursive: true` → `BelongsToRecursiveRelation`
   - `RelationType.One` → `BelongsToRelation`
   - `RelationType.Many` → `OneToManyRelation`
   - `RelationType.ManyToMany` → `ManyToManyRelation`
   - `RelationType.Query` → `QueryRelation`
   - `RelationType.Virtual` → `VirtualRelation`
3. `IOrmRelation.execute(callback)` runs the callback with `this` bound to the relation query (the target-side builder). A `QueryRelation` binds it to the owner query instead. A `VirtualRelation` stores it for later.
4. When the query compiles, each relation's `compile()` runs once:
   - `BelongsToRelation` adds a `LEFT JOIN` on the target table to the same query. Target columns come back aliased as `<sep><Relation><sep>.<column>`. `BelongsToRelationResultTransformMiddleware` nests them under the alias separator of the joined model's connection (`AliasSeparator`: `$` by default, `#` on SQL Server); its constructor takes that separator, default `$`. Only a key whose leading segments are wrapped in the separator (`$Owner$.$Account$.Name`) is nested, and only those segments lose it: a column name keeps a separator it contains (`$Owner$.a$b` gives `Owner['a$b']`), and an own column such as `$weird` stays where it is. `BelongsToPopulateDataMiddleware` runs the nested relations' middlewares. A query that selects no columns (`Model.query()`) first selects `<sep><Model><sep>.*`, so the queried model keeps its own columns next to the joined ones.
   - `OneToManyRelation` adds `HasManyRelationMiddleware`. After the owners hydrate, it runs one query: `WHERE <ForeignKey> IN (<owner keys>)`.
   - `ManyToManyRelation` adds `HasManyToManyRelationMiddleware`. It runs one query on the junction table joined to the target table, filtered by `<JunctionModelSourceModelFKey_Name> IN (<owner keys>)`.
   - `QueryRelation` adds `QueryRelationMiddleware`. It calls the `@Query` callback once with all owners, then the mapper once per owner.
   - `VirtualRelation` adds `VirtualRelationMiddleware`. For every owner it resolves the relation class and awaits its `populate()`.
5. Every loaded relation object gets `Populated = true` and the owner records it with `snapshotRelation()`.

```mermaid
sequenceDiagram
  participant App
  participant QB as SelectQueryBuilder (Order)
  participant Rel as OneToManyRelation
  participant MW as HasManyRelationMiddleware
  participant Db as OrmDriver
  App->>QB: populate('Lines', callback)
  QB->>Rel: _getRelationInstance('Lines').execute(callback)
  App->>QB: await
  QB->>Rel: compile()
  Rel->>QB: attachMiddleware(HasManyRelationMiddleware)
  QB->>Db: SELECT orders
  Db-->>QB: rows hydrated into Order models
  QB->>MW: afterHydration(orders)
  MW->>Db: SELECT order_lines WHERE order_id IN (...)
  Db-->>MW: rows hydrated into OrderLine models
  MW-->>QB: one OneToManyRelationList per order, Populated = true
```

Filtering with `whereExist()`:

1. `whereExist(relation, callback?)` or `whereNotExists(relation, callback?)` on any where-capable builder (select, update, delete) calls `buildExistsClause()`.
2. A ready sub-query (an `ISelectQueryBuilder`) becomes an `ExistsQueryStatement` directly. It is correlated with the builder the call is made on, so `whereColumn(column, '=', outer(column))` inside it names that builder; a sub-query already correlated with another query throws `InvalidArgument`. See [Filtering](28-filtering.md).
3. A relation name resolves the relation descriptor with `getRelationDescriptor()`, then the `ExistsRelationHandler` whose `Type` matches. No handler throws `OrmException` (`no ExistsRelationHandler registered for relation type ...`). Query and Virtual relations have none.
4. The handler returns a correlated sub-query, which the builder wraps in `EXISTS` / `NOT EXISTS`:
   - `OneExistsRelationHandler` (belongs-to) without a callback adds `<ForeignKey> IS NOT NULL` (`whereExist`) or `<ForeignKey> IS NULL` (`whereNotExists`) and no sub-query. With a callback it returns a sub-query on the target table, correlated on `<target>.<PrimaryKey> = <source>.<ForeignKey>`; `whereExist` also adds `<ForeignKey> IS NOT NULL`, `whereNotExists` adds nothing beside its `NOT EXISTS`, so a row with a NULL key is kept. The handler learns which of the two it builds from the optional last argument `negated` of `ExistsRelationHandler.apply()`.
   - `ManyExistsRelationHandler` (has-many) correlates the target table on `<target>.<ForeignKey> = <source>.<PrimaryKey>`. The callback filters the target.
   - `ManyToManyExistsRelationHandler` correlates the junction table on its source column. With a callback it right-joins the target table and applies the callback there.
5. The sub-query alias is `<table>_exists`. A sub-query nested in one that already reads under that alias (a self relation written inside its own `whereExist()` callback: `Parent` inside `Parent`) takes the first alias not used by the queries it is nested in, up to the nearest join (a many-to-many target or a join callback, where `outer()` stops as well): `<table>_exists2`, `<table>_exists3`, ...; a many-to-many target joined inside a join of the same model joins as `$Model2$`; each level then correlates with its own parent. The outer alias is read at compile time, so a later `setAlias()` and `clone()` stay correct.
6. The belongs-to and has-many correlation stays outside an `OR` of the callback: `whereExist('Items', function () { this.where('Sku', 'B').orWhere('Sku', 'Q') })` compiles `WHERE ( Sku = ? OR Sku = ? ) AND order_id = <outer>.Id`; a soft-delete or archive filter of the target comes first.
7. The sub-query is not a statement of its own, but query middlewares treat it like one: when the outer statement executes, [`beforeQueryExecution` runs for the sub-query](30-query-middlewares.md#sub-queries) too. For a many-to-many relation that sub-query selects from the junction model; the target is a join inside it.

### Relation columns in conditions

A dotted column names a column of a related model: `'Order.Total'`, `'Order.Client.Name'`.

- At the top of a select, `where('Order.Total', 10)` populates `Order` and filters inside it. For a belongs-to that filters the parent rows; for a has-many or many-to-many it filters only the populated children.
- Under `orWhere` / `orWhereNot`, inside a group or a `whereAny()` branch, on an update or delete and inside a `whereExist()` callback, the condition is `EXISTS` over the relation:

```ts
await OrderItem.where('Sku', 'B').orWhere('Order.Total', 10);
// WHERE Sku = ? OR ( order_id IS NOT NULL AND EXISTS ( SELECT * FROM orders as orders_exists
//   WHERE orders_exists.Total = ? AND orders_exists.Id = order_items.order_id ) )
```

- A has-many or many-to-many hop matches when any related row matches. Each further segment nests one more `EXISTS`.
- A path that reaches the same table twice, or continues past a many-to-many relation, throws `InvalidArgument`; write the nesting with `whereExist()` callbacks instead.
- The `EXISTS` is a group: next to a condition on an aggregate column of the query it follows the `HAVING` rules (an `OR` between them throws at the call). A condition on an aggregate column of the related model goes into the sub-query's own `HAVING`.
- The sub-query applies the related model's own `@SoftDelete` scope and, with `@spinajs/tenancy-orm` in row mode, its tenant condition, as `whereExist()` does. It is not filtered by the related model's access policy: `.accessible()` filters the outer query only. A top-level `where('Order.Total', 10)` joins the relation instead and does not apply the related model's soft delete, so it can match a soft-deleted order where the `EXISTS` forms do not.
- On a many-to-many relation `whereExist('Tags')` without a callback tests the links alone: a link to a missing, soft-deleted or archived target counts. With a callback, an empty one too, only a target that is neither soft-deleted nor archived counts, as for `populate()`. This callback has no `withDeleted()`; to count deleted targets, pass a query of the junction model: `whereExist(PostTag.query().whereColumn('post_id', '=', outer('Id')).whereIn('tag_id', Tag.query().withDeleted().where('Name', 'vip').select('Id')))`.
- Inside a sub-query of the same table (a self relation inside `whereExist('Parent', ...)`) a relation column takes the next free alias (`<table>_exists2`) and correlates with the sub-query it is written in.
- The object form says the same with objects: `where({ Order: { Total: 10 } })`, `where({ Order: { Client: { Name: 'acme' } } })`, `where({ Items: [{ Sku: 'A' }, { Sku: 'B' }] })`. It is always an `EXISTS`, also at the top of a select, and populates nothing. A list of several objects is a `whereAny()` inside the sub-query, so an element with a key on an aggregate column of the related model throws `InvalidArgument` (a branch on an aggregate column, see [Filtering](28-filtering.md#important-behaviour)). An object that walks one table twice in a row (`{ Parent: { Parent: { Name: 'x' } } }`) nests one sub-query per level.

## Decorators

| Decorator | Target | Options | Effect |
| --- | --- | --- | --- |
| `@BelongsTo(targetModel, foreignKey?, primaryKey?)` | Property typed `SingleRelation<T>` | `targetModel`: class, or the class name as a string when the class is declared later or its file imports this one. `foreignKey`: column on this model. `primaryKey`: join column on the target. | One-to-one reference, `RelationType.One`. Eager populate is a `LEFT JOIN`. |
| `@HasMany(targetModel, options?)` | Property typed `Relation<T, Owner>` | `IHasManyDecoratorOptions`: `foreignKey`, `primaryKey`, `orphan`, `factory`, `type` | One-to-many list, `RelationType.Many`. Loaded by a second query. |
| `@HasManyToMany(junctionModel, targetModel, options?)` | Property typed `Relation<T, Owner>` | `IHasManyToManyDecoratorOptions`: `sourceModelPKey`, `targetModelPKey`, `junctionModelSourcePk`, `junctionModelTargetPk`, `factory`, `type` | Many-to-many list through `junctionModel`, `RelationType.ManyToMany`. A link whose target row no longer exists is not a member. |
| `@JunctionTable()` | Property of the many-to-many target model, typed as the junction model | none | Receives the junction row's columns as a junction model instance when the target is loaded through a many-to-many populate. |
| `@Recursive()` | A relation property, placed above its relation decorator | none | Sets `Recursive: true`. Populate loads the whole tree with a recursive CTE, up to 1000 levels on MySQL and SQL Server. Each owner gets its own subtree, whether or not it has a parent. A join or a belongs-to populate in the populate callback is refused with `NotSupported`. Throws `InvalidOperation` when the relation is not declared yet. Supported on `@HasMany` only; populating a recursive relation of another kind (`@BelongsTo`, `@HasManyToMany`, `@Query`, `@Virtual`) throws `NotSupported`. To walk up to the root, see [Load the parent chain of a node](#load-the-parent-chain-of-a-node). |
| `@Query(callback, mapper)` | Property typed `Relation<T, Owner>` | `callback(owners)` returns a select builder. `mapper(owner, rows)` returns one model or an array. | Custom relation, `RelationType.Query`. Read-only. |
| `@Virtual(relationClass?)` | Property typed as a `Relation` subclass | `relationClass`: defaults to the property's declared type, which comes from the manifest in a [build without decorator metadata](../manifest/06-building-without-decorator-metadata.md) | Custom relation, `RelationType.Virtual`. Populate calls `relationClass.populate()` once per owner. |

Decorators run in property order. Declare `@Primary()` above every relation that defaults a key from this model.

### Default key names

| Decorator | Descriptor key | Option | Default |
| --- | --- | --- | --- |
| `@BelongsTo` | `ForeignKey` (column on this model) | `foreignKey` | `<property name lowercased>_id`, e.g. `Customer` → `customer_id` |
| `@BelongsTo` | `PrimaryKey` (column on the target) | `primaryKey` | The target's primary key. For a string target it is read when first accessed. |
| `@HasMany` | `ForeignKey` (column on the target) | `foreignKey` | `<source class name lowercased>_id`, e.g. `Order` → `order_id` |
| `@HasMany` | `PrimaryKey` (column on this model) | `primaryKey` | This model's primary key. |
| `@HasManyToMany` | `PrimaryKey` (this model's key) | `sourceModelPKey` | This model's primary key |
| `@HasManyToMany` | `ForeignKey` (the target's key) | `targetModelPKey` | The target's primary key. |
| `@HasManyToMany` | `JunctionModelSourceModelFKey_Name` | `junctionModelSourcePk` | `<source class name lowercased>_id` |
| `@HasManyToMany` | `JunctionModelTargetModelFKey_Name` | `junctionModelTargetPk` | `<target class name lowercased>_id` |

A relation joins on exactly one column per side. `_relationDefaultKey()` throws `InvalidOperation` (`relation <name> cannot default its join column: model <M> has a composite primary key ...`) when a default would come from a composite key. Pass the key explicitly in that case.

### Relation option interfaces

| Interface | Field | Type | Meaning |
| --- | --- | --- | --- |
| `IRelationDecoratorOptions` | `factory` | `(owner, relation, container) => Relation` | Builds the relation object instead of the default class. |
| `IRelationDecoratorOptions` | `type` | `Constructor<Relation>` | Relation class to instantiate instead of the default; the same as declaring the property with the class. The option takes a class that is generic in its models; a list typed to one model is declared on the property. A query's `populate()` of a `@HasManyToMany` builds a `ManyToManyRelationList` whatever `type`, `factory` or the property says. |
| `IHasManyDecoratorOptions` | `foreignKey`, `primaryKey` | `string` | Join columns, see the defaults above. |
| `IHasManyDecoratorOptions` | `orphan` | `OrphanPolicy` | What `save()` does with a removed child. |
| `IHasManyToManyDecoratorOptions` | `sourceModelPKey`, `targetModelPKey`, `junctionModelSourcePk`, `junctionModelTargetPk` | `string` | Join columns, see the defaults above. |

## Services and extension points

| Service | Role | Default implementation | How to override |
| --- | --- | --- | --- |
| `ORM_RELATION_HAS_MANY_FACTORY` (`'__orm_relation_has_many_factory__'`) | Maps a `@HasMany` property's declared type to the list class | Returns `OneToManyRelationList` for a property typed `Relation`, any other declared class as-is | `DI.register(factory).asToken(ORM_RELATION_HAS_MANY_FACTORY)` program-wide; the last registration wins. `factory(container, type)` returns a class |
| `ORM_RELATION_HAS_MANY_TO_MANY_FACTORY` (`'__orm_relation_has_many_to_many_factory__'`) | Same for `@HasManyToMany` | Returns `ManyToManyRelationList` for `Relation`, any other class as-is | Same, with this token |
| `ExistsRelationHandler` | Builds the `EXISTS` clause for one `RelationType` | `OneExistsRelationHandler`, `ManyExistsRelationHandler`, `ManyToManyExistsRelationHandler` | Subclass it, implement `Type` and `apply()`, register with `@Injectable(ExistsRelationHandler)`. The last handler registered for a `Type` wins, so yours replaces the built-in one for that type program-wide. `apply()` must honour `callback` and `negated`: it also gets `whereExist()` with conditions, `whereNotExists()` and conditions on a dotted name. `RelationType.Query` and `RelationType.Virtual` have no built-in handler. |
| `Relation` subclasses | List object a relation property holds | `OneToManyRelationList`, `ManyToManyRelationList`, `ManyQueryRelationList` | Type the property as your subclass, or pass `factory` |

Relation object classes:

| Class | Holds | Created for |
| --- | --- | --- |
| `SingleRelation<R, O>` | `Value: R \| null \| undefined` | `@BelongsTo` |
| `OneToManyRelationList<T, O>` | Array of `T` | `@HasMany` |
| `ManyToManyRelationList<T, O>` | Array of `T` | `@HasManyToMany` |
| `ManyQueryRelationList<R, O>` | Array of `R`, read-only | `@Query` when the mapper returns an array |
| `SingleQueryRelation<R, O>` | `Value: R` | `@Query` when the mapper returns one model |

Relation (list) methods, from `IRelation` and the abstract `Relation` class:

| Member | Writes to the database | Behaviour |
| --- | --- | --- |
| `Populated: boolean` | — | `true` once data was loaded, even when nothing was found. |
| `TargetModelDescriptor` | — | Descriptor of the target model. |
| `populate(callback?)` | no (reads) | Loads the owner's members into this list. |
| `remove(predicate)` / `remove(model \| models)` | no | Removes members, matched by primary key; unsaved models by reference. Returns the removed members. |
| `set(models \| (members, pKey) => models)` | no | Replaces all members. Accepts a `Dataset` closure. |
| `union(dataset, comparator?)` | no | Adds members not present yet. The list's own instance wins over a duplicate. |
| `diff(dataset, comparator?)` | no | Returns the symmetric difference. Pure. |
| `intersection(dataset, comparator?)` | no | Returns the dataset's members also in the list. Pure. |
| `empty()` / `clear()` | no | Empties the list. `clear()` is async. |
| `update()` | yes | Inserts or updates; deletes nothing. |
| `sync(callback?)` | yes | Inserts or updates, then removes rows missing from the list. `callback` is applied to the removing statement. |

`Dataset.diff()`, `Dataset.intersection()` and `Dataset.union()` return closures `(members, pKey) => models` for `set()`.

`ManyToManyRelationList` adds two:

| Member | Writes to the database | Behaviour |
| --- | --- | --- |
| `add(member, junction?)` | no | Adds a member with the junction model to write for its link, so the link's own columns can be set: `order.Tags.add(tag, { Position: 1 })`. |
| `junction(member)` | no | The junction model the list holds for a member, `undefined` when it holds none. |

`SingleRelation` methods:

| Member | Writes to the database | Behaviour |
| --- | --- | --- |
| `attach(model \| null)` | no | Sets `Value` and writes the target's join column into the owner's foreign key (`null` on detach). |
| `detach()` | no | `attach(null)`. |
| `set(model)` | yes | `attach()` then `owner.update()`, in one transaction. |
| `remove()` | yes | `detach()`, `owner.update()`, `Value.destroy()`, in one transaction. With a `NOT NULL` foreign key the delete runs before the update: a constraint with `ON DELETE CASCADE` deletes the owner's row too, without one the call fails and nothing is deleted. |
| `populate(callback?)` | no (reads) | Loads the target where `<PrimaryKey> = owner.<ForeignKey>`. |

Setting the foreign-key column to `null` on a model whose relation holds nothing detaches it for `update()` and `save()`: NULL is written. An insert writes that NULL too, as for a plain column, so a `NOT NULL` key given `null` is refused with `InvalidArgument` (`value column <column> cannot be null`). A key the caller did not set (`undefined`, or the `null` the constructor filled in from the column default) is left out of the insert, so the database default applies. An assignment of `null` to a key the constructor already filled with `null` is not seen; pass `null` to the constructor or `fill()` to have it written, also on a conflict. The extra foreign keys of a junction model added with a link (`relation.add(member, { added_by_id: null })`) follow the same rule.

### Relation queries

While a select is being built, each populated relation is an `OrmRelation` on it: the object behind `populate()`, not the list on the model. A populate callback receives it as its argument, and a package that changes queries finds it in `builder.Relations`.

| Member | Meaning |
| --- | --- |
| `Name`, `Descriptor`, `Alias` | The relation's name, its `IRelationDescriptor` and the alias its columns are selected under. |
| `SourceQuery` | The select the relation was created on, whose rows it fills. |
| `parentRelation` | The relation this one is nested in, `undefined` at the top. |
| `RelationQuery` | The select over the target rows. Only on a `NativeOrmRelation`: belongs-to, has-many, many-to-many and recursive relations. |
| `execute(callback)` | Runs `callback` on the target-side query; `populate()` calls it. |
| `executeOnQuery(callback)` | Runs `callback` with `this` bound to `SourceQuery` instead. Does nothing on a virtual relation. |
| `TableJoinQuery` | `ManyToManyRelation` only: the select over the junction table that the target is joined to. |

A `QueryRelation` and a `VirtualRelation` have no target-side query, so they are not `NativeOrmRelation`s although the callback's type says so: `RelationQuery` is `undefined` there.

## Important behaviour

### How `populate()` loads

- **A has-many, many-to-many or recursive populate matches keys by text form.** A key that hydrates as `1` on one side and `'1'` on the other (a `TEXT` foreign-key column against an `INTEGER` key, an `@Int64` key) still pairs a child with its owner: numbers and bigints are compared as their `String()`; `null` and other values are compared as they are. A text key that is not the number's canonical decimal form (`'01'`, `'1.0'`) does not match.
- **A `where()` in a belongs-to populate callback filters the parent rows.** The relation query is merged into the parent query. Wrap conditions in `whereOnJoin()` to put them in the `LEFT JOIN ... ON` clause instead.
- **The conditions of a populate callback stay together.** A belongs-to callback's conditions, raw conditions included, reach the parent query's WHERE as one parenthesized AND group, so an `orWhere()` in the callback cannot widen the parent query past its own conditions or past what a `beforeQueryExecution` middleware added (an `.accessible()` plan, a tenant filter): `where('Id', 1)` with a populate of `Name = 'a' OR Name = 'b'` compiles to `Id = 1 AND ( Name = 'a' OR Name = 'b' )`, and a callback that starts with `orWhere()` is ANDed like any other. A nested belongs-to populate's group is ANDed beside its parent relation's group, not inside it, and aggregate conditions stay in HAVING. A has-many, many-to-many or recursive populate groups the callback's conditions before the parent key filter: `( a OR b ) AND fk IN (…)`. A nested belongs-to populate's group is ANDed beside that group too: `( a OR b ) AND ( nested ) AND fk IN (…)`.
- **The relation's own condition stays outside an `OR` of the application.** A top-level `orWhere()` of the parent query does not capture a belongs-to callback's group: `where('Sku', 'A').orWhere('Sku', 'B')` with a populate of `Total = 20` compiles to `( Sku = ? OR Sku = ? ) AND ( Total = ? )` and returns only the rows whose related row matches, nested belongs-to groups included. A lazy `populate(callback)` on a loaded model (`order.Items.populate(...)`, `item.Order.populate(...)`) keeps the owner key outside the callback's `OR`: `order_id = ? AND ( Sku = ? OR Sku = ? )` reads this owner's rows only, and `withDeleted()` or `withArchived()` in the callback removes the soft-delete or archive filter, never the key.
- An `orWhere()` in a populate callback also binds against the conditions the relation query got elsewhere (a query middleware of the related model, an earlier `populate()` of the same relation, a `where('Relation.Column', …)` on the parent); write such an OR inside a nested `where(function () { … })` to keep it to the callback's own conditions.
- Joins added inside a belongs-to populate callback nest inside that relation's `LEFT JOIN`. They do not filter parent rows. A nested join without an explicit alias is named after the relation and the joined model: `$Order.UowClient$`, and on SQLite `$Order_UowClient$`, because SQLite does not resolve a dotted alias inside the parentheses from the outer select list. A join under a nested populate (`populate('Order', function () { this.populate('Client', function () { this.leftJoin(...); }); })`) still fails on SQLite (`no such column: $Order$.$Client$.Id`): the nested populate's own alias sits inside those parentheses.
- A belongsTo populate is a join on the owner's statement. A query middleware cannot filter the target through `beforeQueryExecution`; it adds a condition to the join with [`onJoin`](30-query-middlewares.md#conditions-on-joined-tables).
- `Model.query()`, `Model.select()` and `Model.where()` all return full owners under a belongs-to populate, nested and multiple populates included; the owner's `*` is emitted once. An explicit owner column list, such as `query().select('Id')`, is kept as it is.
- A populated belongs-to whose foreign key is `NULL`, or whose target is soft-deleted or archived, is empty: `Value` is `undefined` and `Populated` is `true`. The target's filters go to the join's `ON`, so the owner is still returned; `withDeleted()` / `withArchived()` in the populate callback load the target. The same holds when relations are populated under it (`populate('Plan.Forecast')` on an owner without a plan), at any depth.
- Every populate, eager or lazy, applies the target model's `@SoftDelete()` / `@Archived()` filters. A dotted `where('Parent.Name', ...)` therefore matches no owner whose parent is deleted, and `orderBy('Parent.Name')` sorts such an owner as `NULL`. A many-to-many populate, eager, lazy or static, also applies the junction model's own filters, which `withDeleted()` / `withArchived()` in the populate callback do not remove.
- Has-many and many-to-many run one extra query per relation, not per owner. When the parent query returns no rows, the extra query is skipped.
- Belongs-to columns are aliased with the connection's `AliasSeparator` (default `$`, so `$Customer$.Name`). See [Connections](./01-connections.md).
- `compile()` runs once per relation object. Calling `toDB()` twice produces the same SQL.
- `clone()` copies a relation that has not compiled through the optional `IOrmRelation.cloneFor(query, owner)`, so it compiles into the clone alone. A custom relation without `cloneFor` is shared by the clone and compiles into the original query only.
- `populate()` matches relation names case-insensitively. The static `Model.populate(relation, owner)` uses `Relations.has()` and is case-sensitive.

### The static `Model.populate()`

- The static `Model.populate(relation, owner)` returns a builder for the related rows. It throws `OrmException` for Query and Virtual relations. The builder is a query of the target model, so query middlewares (soft delete, tenancy, authz-orm `.accessible()` and its guard) apply the target model's rules.
- For a belongs-to or many-to-many relation, and a has-many whose `primaryKey` is not the owner's primary key, the target keys are read when the builder runs, by queries of the owner's model (and the junction model), so query middlewares confine them too: an owner they hide gives no rows, and so does an owner whose foreign key is null. A belongs-to owner passed as a model instance whose foreign key is set is not read again; its key is added when the builder runs, like the others. An instance whose foreign key reads null (not loaded, or null) is read again.
  - The owner and junction reads carry no access mark. authz-orm checks the owner read as a single-object load of the owner's model: in a route whose decision is conditional, guard mode `throw` refuses it with `AuthzConfigError`. A junction model with `@AccessResource` is refused in mode `throw` too. The owner is not filtered by an owner permission: load it with `.accessible()` first and pass the instance when that matters.
  - `withDeleted()`, `onPrimary()` and `database()` on the builder apply to the target query only; the owner and junction reads use their models' defaults, so a soft-deleted owner gives no rows.
  - Used as a sub-query (`whereIn(column, Model.populate(...))`), the keys are read when the outer statement runs, as for any sub-query's middlewares. `toDB()` alone compiles without them. Each keyset page of `stream()` reads them again.
  - The builder holds the owner's key only when it runs; `toDB()` and a builder sent with `driver.execute()`/`executeStream()` read every target row: await or stream it.
  - The keys are added by a query middleware of order 96, after the authz-orm guard (95): an application query middleware ordered before it sees the target query without its keys. The caller's conditions become one group before the keys are ANDed, so an `orWhere()` on the builder stays inside the owner's targets.

### Keys and models of a relation

- `Orm` resolves every `TargetModel` by class name when it starts. An unknown name throws `OrmException` (`type <T> not found for relation <name> in model <M> in file <file>`).
- The junction model of a `@HasManyToMany` must be a registered model. Otherwise eager populate throws `InvalidOperation` (`junction model <J> of relation <name> is not registered in the Orm`).
- `ManyToManyRelationList.populate()` finds the junction's relations by target class. The junction model must declare a `@BelongsTo` to both sides, or it throws `OrmException` (`junction model <J> of relation <name> declares no relation targeting <T>; add a @BelongsTo for it`). `update()` and `sync()` do not need them.
- `@Hidden()` on a relation property drops it from `dehydrateWithRelations()` and from the response schema. See [Models](./02-models.md) and [JSON schema](./11-json-schema.md).

### What a loaded relation holds

- A `@JunctionTable()` property is set only on a target loaded through a many-to-many populate. Both the eager `populate()` of a query (`Post.where(...).populate('Tags')`) and the lazy `post.Tags.populate()` set it to the junction row the list keeps, so `tag.Link === post.Tags.junction(tag)` and `post.save()` writes a change made through `tag.Link`. Only a property typed as this relation's junction model is set: a property typed as another junction model stays as it was. Every other read leaves it `undefined`: a plain query, a belongs-to or has-many populate.
  - `populate()` sets the property; later list operations do not. `add(tag, junction)` replaces the row the list keeps but not `tag.Link`, and a tag moved into another list keeps the row it was loaded with.
- `Populated` separates "loaded and empty" from "never loaded". `save()` skips the relations of a loaded model that were never loaded. See [Unit of work](./07-unit-of-work.md).
- Lists built by a `@Recursive()` populate are plain `OneToManyRelationList` objects without `Populated` set.
- The recursive query of a `@Recursive()` populate selects the target's columns without aliases, so its rows are keyed by column name.
- `SingleRelation.populate()` uses `firstOrFail()` when the owner's foreign key column is not nullable, so a missing target throws. An owner whose foreign key is `null` or `undefined` (a model never saved, a NULL column, a select that left the column out) sends no statement. When the column is nullable the relation is populated: `Value` is `null` for a `null` key and stays `undefined` for an `undefined` one, because a `null` `Value` is written as a detach and would clear a stored key the model did not load. When the column is not nullable `populate()` throws `InvalidOperation` (`cannot populate <relation> of <model>: its <column> is not set`).
- `OneToManyRelationList.populate()` sets each child's back-reference relation (the child relation with the same `ForeignKey`) to the owner. It does not mark the owner dirty.
- The `populate()` of a has-many, many-to-many or metadata list whose owner has no join value (its relation source column, the key by default, is `null` or `undefined`: a model never saved, or a saved one whose non-key source column is NULL) resolves with an empty, populated list and sends no statement. `0` and `''` are join values. Querying `<foreign key> IS NULL` instead would load every row of the table that belongs to no owner. The batched `populate()` of a query finds no rows for such an owner either; for `SingleRelation.populate()` (belongs-to) see above.

### Filtering by a relation

- `whereNotExists()` on a belongs-to relation keeps the rows without a parent: `<ForeignKey> IS NULL` without a callback, `NOT EXISTS (...)` with one (a row with a NULL key has no parent to match). Without a callback only the key is tested: a key pointing at a missing, soft-deleted or filtered-out parent counts as a parent. With a callback the target's soft-delete, archive and query-middleware conditions stay inside the sub-query, so such a row counts as without a parent.
- The builder method is `whereExist()`; the static model method is `whereExists()`.

### Changing the members of a list

- `remove()`, `set()`, `union()`, `diff()` and `intersection()` change memory only. Persist with `sync()`, `update()` or `save()`.
- Set operations without a comparator compare by primary key. A model without primary key columns throws `OrmException` (`set operation compares by primary key, but the model declares no primary key columns ...`). Unsaved models are equal only to themselves.
- `slice()`, `filter()`, `map()` and `splice()` on a relation return a plain `Array`, not a relation.
- `OneToManyRelationList.update()` and `sync()` write each member that has a change, after setting its foreign key to the owner. A loaded member gets `update()` of its changed columns (the moved foreign key included); a row deleted since loading is not written again and nothing reports it; a version column (`@Version`) makes the update fail instead. A new member (never in the database) without a key value gets a plain `insert()`. A new member that carries a key value is written with `insert(InsertBehaviour.InsertOrUpdate)`, because that key may name an existing row. One select before it looks for a row with that key and another owner (soft-deleted and archived rows included; a NULL foreign key is no owner). Such a row is refused with `OrmException` (`relation <relation> of <Owner>: <Model> <key> belongs to another owner; ...`) and nothing of the call is written; to move a row, load it and add the loaded model. Take member keys from rows your code has loaded, never from the client; inside a tenant such a member is refused. A member without a change writes nothing. Inside a tenant `@spinajs/tenancy-orm` lets the update and the plain insert run and refuses the upsert.
- `OneToManyRelationList.sync()` deletes the target rows that point at the owner but are missing from the list. A `@SoftDelete` target is stamped instead. It does **not** read the orphan policy; only `save()` does.
- To move a loaded row to another owner, take it off the old list and add it to the new one: `newOrder.Lines.add(line)`. `update()`, `sync()` or `save()` of the new owner writes the new key and points the row's belongs-to at the new owner. Write the new owner first: `sync()` of the old list deletes a row that still points at it. When two owners exchange rows, call `update()` on both lists first, then `sync()`. A foreign key that is part of the row's primary key is never updated: such a row cannot be moved this way; delete it and insert a new one. An owner you attached to the row since loading it (`line.Order.attach(other)`) wins over the list.
- `sync()` needs a saved owner. When the owner's value in the relation's source column is `null` or `undefined` (a model never saved has the key `null`), `sync()` and `update()` of either list, a metadata relation's `update()` and `delete(key)`, `save()` of a new, changed or removed many-to-many link (a changed link with its own key excepted), and `save()` of a has-many child or a belongs-to whose owner has no key throw `OrmException` (`<sync | update | insert | delete> of relation <name> of <Owner> needs the owner's key value (<column>)`) before any statement: `WHERE <foreign key> IS NULL` would reach every row of the table that belongs to no owner. `0` and `''` are keys. Insert or `save()` the owner first. A model write whose belongs-to holds a target without its join-column value is refused as the next bullet says.
- A many-to-many link holds the values of the columns `sourceModelPKey` and `targetModelPKey` name, the primary keys by default. `save()`, `update()` and `sync()` write and compare those values; the list itself tells its members apart by primary key. A member whose value there is `null` or `undefined` (not loaded, or generated by the database in the insert just made) throws `OrmException` (`a link of relation <name> of <Owner> needs the target's key value (<Target>.<column>)`) when its link is inserted, updated by the pair or deleted, and in every `update()` and `sync()` of the list; the transaction rolls back.
- The belongs-to check of a model write (`<insert | update> of relation <name> of <Model> needs the owner's key value (<foreign key>)`, from `insert()`, `update()`, `archive()` and the static `insert()`) is judged when the statement's values are built and refused as the first query middleware of the statement (`order -1000`): no `beforeQueryExecution` of a tenant scope, access filter or write capture sees a refused write. When a registered middleware asks for a transaction, the refusal happens inside it and rolls it back. A write that sends no statement is not checked.
- `sync(callback)` applies `callback`, with the builder as `this`, to every update and delete statement it builds itself, after the statement is built and before it runs: the one-to-many orphan delete (the soft-delete stamp, an update, for a `@SoftDelete` target) and the many-to-many orphan delete of junction rows. It is not applied to the many-to-many select of existing links or to the inserts. A condition it adds narrows what the statement removes (see [Replace an order's tags](#replace-an-orders-tags)). `update()` takes no callback.
  - The callback's conditions are one group, ANDed with the owner key and the kept members: `WHERE order_id = ? AND Id NOT IN (?) AND ( <the callback's conditions> )`. An `orWhere()` is an alternative inside that group, so a callback that uses the typed where API narrows what `sync()` removes and never widens it past the owner. The owner key and the kept members hold even when the callback removes or reorders the statement's where statements or changes their `Boolean` connector. A callback that adds no condition leaves the statement as it was.
  - A raw condition (`this.where(RawQuery.create(...))`) is emitted verbatim inside the group, so its parentheses must balance; an unbalanced one can close the group early.
  - The callback runs synchronously. When it throws, `sync()` rejects and its transaction rolls back, inserts included.
  - An `async` callback, or any callback that returns a promise, is refused: `sync()` rejects with `OrmException` (`the sync() callback must be synchronous: it returned a promise, and conditions added after an await would not be confined to the owner`) before the statement runs, and its transaction rolls back. A rejection of the callback's own promise is not reported as unhandled. Returning the statement itself (`return this.where(...)`) is allowed.
  - Only what the callback does before it returns counts. Changing a stored `this` later is not covered.
  - `this` is an `IRelationSyncStatement`: the where builder of the statement, over untyped rows because a many-to-many statement is on the junction model. Every `where` form type-checks there, `this.where('tag_id', tagId)` included. Methods only the delete or only the update builder has are not on it.
  - Packages add their builder methods to `IRelationSyncStatement` by declaration merging, as they do for the update and delete builders; `@spinajs/authz-orm` adds `this.accessible(permission)` there.
  - Query middleware tells these statements apart with [`query.Context.relationSync`](./30-query-middlewares.md#statements-of-a-relation-lists-sync-and-update).
- `sync()` and `update()` run in a transaction; inside a caller's transaction they take a savepoint. See [Transactions](./08-transactions.md).
- `sync()` and `update()` build every statement on a model: target rows on the target model, junction rows (the select of existing links, the inserts and the orphan delete) on the junction model. Query middleware, the model's column converters and the [write capture](./25-write-capture.md) apply to them:
  - Key and foreign-key values of the select of existing links, the junction inserts, the junction delete and the one-to-many orphan delete pass the model's declared column converters, so a key stored in another form (a `@Uuid()` key stored as 16 bytes) matches its rows. The links found are read through the junction column's converter before they are compared with the members' keys.
  - The junction select and delete run on the relation's connection and are qualified with the database of the junction model's own connection (its `Options.Database`).
  - A tracked model records a `delete` history entry for each orphan. Inside a tenant, the select and the orphan delete of a tenant model are confined to the tenant scope.
  - Read auditing sees the junction select when the junction model is audited.
  - On an `@AccessResource` target or junction model, `@spinajs/authz-orm`'s [runtime guard](../authz-orm/07-runtime-guard.md#a-relation-lists-sync) checks the statements that remove orphans: mark them in the `sync()` callback, or run the call as `SYSTEM`.
  - A write-capture observer interested in a junction or target model with a composite primary key makes the orphan delete throw `write capture: <Model> needs a single-column primary key, it has <n>`, like every other write of that model.
  - The select of existing links still counts soft-deleted and archived junction rows.
- `ManyToManyRelationList.sync()` deletes the links of targets the list does not hold. After `populate()` these include targets that no longer exist, are soft-deleted, or were refused by a query middleware. `save()` and `update()` keep those links; to unlink one member, use `remove(member)` and then `save()` of the owner.
- `ManyToManyRelationList.sync()` skips members that already have a junction row, so repeated calls do not duplicate links. A member the list holds twice, as one instance or as two with the same key, gets one link from `save()`, `update()` and `sync()`, with the junction data of its first entry; the data of a later entry is not written. When a pair may have several junction rows, write them through the junction model.
- `ManyToManyRelationList.update()` and `sync()` write the link of a member without a junction row as a plain insert on the junction model, one statement per link, built like the junction rows of `save()`: the columns of the junction model the list holds for the member (`add(member, junction)`), then the two key columns. A member added without junction data gets the columns a new junction model is constructed with (defaults, `@CreatedAt`), without the not-null check of `toSql()`: a column the new model leaves empty is left to the insert's middleware or the database. `save()` writes the two keys alone for such a link. Before the insert a given junction model is prepared as `ModelBase.insert()` prepares a model: client-side keys are generated, an `assigned` key without a value throws `OrmException` before the database, the junction's `@BelongsTo` on the owner's and on the member's key column point at them where it declares them (found by column, so a self-referencing junction with two relations to one class works), and a `@Version` column starts at 1 (on the row of a link without junction data too; a failed insert puts the old version back). Afterwards `junction(member)` carries both keys, every other `@BelongsTo` key copied to its column, the generated key when the connection reports one (without a reported key it keeps the key it had, none for a new model, as after `ModelBase.insert()`), the version, and no pending change.
  - It is not an upsert. A pair that another transaction links between the select of existing links and the insert fails on a unique index of the junction table, and `sync()` rolls back; without such an index both links are written.
  - A new member (never in the database) is inserted before its link with a plain `insert()`, so `@spinajs/tenancy-orm` lets it run inside a tenant. One that carries a key value (a generated uuid, an `assigned` key) is looked up first, soft-deleted and archived rows included: when a row has that key, the member is a reference to it, the link is written and the row stays as it is (`post.Tags.add(new Tag({ Id: 5 }))` links the stored tag 5). `save()` has no such lookup: it inserts every new member. A new member without a key whose value in a unique column is stored already fails with `UniqueViolation`; load that row and add the loaded model.
- `ManyQueryRelationList` is read-only. `remove()`, `set()`, `union()`, `diff()`, `intersection()`, `sync()`, `update()` and `populate()` throw `OrmException` synchronously.
- `ManyToManyRelationList.sync()` throws `OrmException` when the target has a composite primary key.
- Without an explicit `orphan`, `save()` nullifies a removed child's foreign key. When that column is reflected as `NOT NULL`, it throws `OrmException` instead of deleting. `OrphanPolicy`: `Nullify` (`'nullify'`), `Delete` (`'delete'`), `SoftDelete` (`'soft-delete'`), `Disable` (`'disable'`). See [Unit of work](./07-unit-of-work.md).
- `ModelBase.attach(model)` adds the model to **every** relation whose target is the model's class. With two relations to the same model, push into the specific relation instead.

## Best practices

- Name a target declared later in the same file by string (`@HasMany('Order', ...)`, `@BelongsTo('Order', ...)`). `Orm` resolves it when it starts.
- Pass `foreignKey` explicitly when the column does not follow `<name>_id`. The defaults come from class and property names, not from the database.
- Use `whereOnJoin()` for conditions on an optional belongs-to target; use `where()` only when the parent row must match.
- Use `whereExist()` to filter by a relation without loading it. It works on update and delete builders too.
- Give every junction model a `@BelongsTo` to both sides, so lazy `populate()` works.
- Add a unique index on the two key columns of a junction table, so a link written twice by concurrent `sync()` calls fails instead of being duplicated.
- Declare `orphan` on every `@HasMany` whose foreign key is `NOT NULL`.
- Use `Dataset.union(...)` with `set()` to merge incoming members, then `sync()` once.

## Patterns and antipatterns

```ts
// Don't: the where() lands in the parent WHERE and drops orders without a VIP customer
Order.query().populate('Customer', function () {
  this.where('Vip', true);
});

// Do: keep every order, attach the customer only when it matches
Order.query().populate('Customer', function () {
  this.whereOnJoin(function () {
    this.where('Vip', true);
  });
});
```

```ts
// Don't: Order is declared further down; the decorator reads it before it exists
@HasMany(Order, { foreignKey: 'customer_id' })
public Orders: Relation<Order, Customer>;

// Do: name it, Orm resolves the class when it starts
@HasMany('Order', { foreignKey: 'customer_id' })
public Orders: Relation<Order, Customer>;
```

```ts
// Don't: an array type is used as-is by the relation factory, so no relation list is created
@HasMany(OrderLine, { foreignKey: 'order_id' })
public Lines: OrderLine[];

// Do: declare the Relation class, the factory maps it to OneToManyRelationList
@HasMany(OrderLine, { foreignKey: 'order_id' })
public Lines: Relation<OrderLine, Order>;
```

```ts
// Don't: remove() changes memory only, nothing reaches the database
order.Lines.remove(cancelledLine);

// Do: persist the change
order.Lines.remove(cancelledLine);
await order.Lines.sync();
```

```ts
// Don't: expect an orWhere() to add rows to the orphan delete; the callback's conditions are one group ANDed
// with the owner, so this removes item B only when its Qty is 9, and never an item of another order
order.Items.remove((i) => i.Sku === 'B');
await order.Items.sync(function () {
  this.orWhere('Qty', 9);
});

// Do: say through the list what goes; a callback can only narrow it
order.Items.remove((i) => i.Sku === 'B' || i.Qty === 9);
await order.Items.sync();
```

```ts
// Don't: without a callback only the key is tested, so an order whose customer row
// was soft-deleted is not an orphan here
const orphans = await Order.query().whereNotExists('Customer');

// Do: a callback reads the customer through its model's query
const orphans = await Order.query().whereNotExists('Customer', function () {});
```

## Examples

### Declare an order with its customer, lines and tags

```ts sample
import { BelongsTo, Connection, HasMany, HasManyToMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  @HasMany('Order', { foreignKey: 'customer_id' })
  public Orders: Relation<Order, Customer>;
}

@Connection('default')
@Model('tags')
export class Tag extends ModelBase<Tag> {
  @Primary()
  public Id: number;

  public Label: string;
}

@Connection('default')
@Model('order_tags')
export class OrderTag extends ModelBase<OrderTag> {
  @Primary()
  public Id: number;

  @BelongsTo('Order', 'order_id')
  public Order: SingleRelation<Order>;

  @BelongsTo(Tag, 'tag_id')
  public Tag: SingleRelation<Tag>;
}

@Connection('default')
@Model('order_lines')
export class OrderLine extends ModelBase<OrderLine> {
  @Primary()
  public Id: number;

  public order_id: number;

  public Sku: string;

  public Quantity: number;

  @BelongsTo('Order', 'order_id')
  public Order: SingleRelation<Order>;
}

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;

  @BelongsTo(Customer, 'customer_id')
  public Customer: SingleRelation<Customer>;

  @HasMany(OrderLine, { foreignKey: 'order_id' })
  public Lines: Relation<OrderLine, Order>;

  @HasManyToMany(OrderTag, Tag)
  public Tags: Relation<Tag, Order>;
}
```

### Load an order for an invoice

```ts sample
import { BelongsTo, Connection, HasMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  public Name: string;

  public Active: boolean;
}

@Connection('default')
@Model('order_lines')
export class OrderLine extends ModelBase<OrderLine> {
  @Primary()
  public Id: number;

  public order_id: number;

  public Quantity: number;
}

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public customer_id: number;

  @BelongsTo(Customer, 'customer_id')
  public Customer: SingleRelation<Customer>;

  @HasMany(OrderLine, { foreignKey: 'order_id' })
  public Lines: Relation<OrderLine, Order>;
}

export async function loadForInvoice(orderId: number): Promise<Order> {
  return await Order.where('Id', orderId)
    .populate('Customer', function () {
      this.whereOnJoin(function () {
        this.where('Active', true);
      });
    })
    .populate('Lines', function () {
      this.where('Quantity', '>', 0);
    })
    .firstOrFail();
}

export async function loadLinesLater(orderId: number): Promise<number> {
  const order = await Order.getOrFail(orderId);

  await order.Lines.populate();
  await order.Customer.populate();

  return order.Lines.length;
}
```

### Replace an order's tags

```ts sample
import { BelongsTo, Connection, Dataset, HasManyToMany, Model, ModelBase, Primary, Relation, SingleRelation } from '@spinajs/orm';

@Connection('default')
@Model('tags')
export class Tag extends ModelBase<Tag> {
  @Primary()
  public Id: number;

  public Label: string;
}

@Connection('default')
@Model('order_tags')
export class OrderTag extends ModelBase<OrderTag> {
  @Primary()
  public Id: number;

  @BelongsTo('Order', 'order_id')
  public Order: SingleRelation<Order>;

  @BelongsTo(Tag, 'tag_id')
  public Tag: SingleRelation<Tag>;
}

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  @HasManyToMany(OrderTag, Tag)
  public Tags: Relation<Tag, Order>;
}

export async function replaceTags(order: Order, tags: Tag[]): Promise<void> {
  await order.Tags.populate();

  // in memory: keep only the requested tags
  order.Tags.set(tags);

  // inserts missing junction rows, deletes the others
  await order.Tags.sync();
}

export async function replaceTagsKeepingPinned(order: Order, tags: Tag[], pinnedTagId: number): Promise<void> {
  await order.Tags.populate();
  order.Tags.set(tags);

  // narrows the orphan delete of junction rows: the pinned tag stays linked
  await order.Tags.sync(function () {
    this.where('tag_id', '<>', pinnedTagId);
  });
}

export async function unlinkTag(order: Order, tag: Tag): Promise<void> {
  await order.Tags.populate();
  order.Tags.remove(tag);

  // the orphan delete removes this link only, whatever else is missing from the list
  await order.Tags.sync(function () {
    this.where('tag_id', tag.Id);
  });
}

export async function addTags(order: Order, tags: Tag[]): Promise<void> {
  await order.Tags.populate();
  order.Tags.set(Dataset.union(tags));
  await order.Tags.update();
}
```

### Find customers with open orders

```ts sample
import { Connection, HasMany, Model, ModelBase, Primary, Relation } from '@spinajs/orm';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;
}

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @HasMany(Order, { foreignKey: 'customer_id' })
  public Orders: Relation<Order, Customer>;
}

export async function customersWithOpenOrders(): Promise<Customer[]> {
  return await Customer.query().whereExist('Orders', function () {
    this.where('Status', 'open');
  });
}

export async function customersWithoutOrders(): Promise<Customer[]> {
  return await Customer.query().whereNotExists('Orders');
}
```

### Load a category tree

```ts sample
import { Connection, HasMany, Model, ModelBase, Primary, Recursive, Relation } from '@spinajs/orm';

@Connection('default')
@Model('categories')
export class Category extends ModelBase<Category> {
  @Primary()
  public Id: number;

  public Name: string;

  @Recursive()
  @HasMany('Category', { foreignKey: 'parent_id' })
  public Children: Relation<Category, Category>;
}

export async function loadCategoryTree(): Promise<Category[]> {
  // start from the roots; every level below is attached to its parent's Children
  return await Category.query().whereNull('parent_id').populate('Children');
}
```

### Load the parent chain of a node

A `@Recursive()` populate loads descendants only; a recursive `@BelongsTo` is refused. To walk up from a node to the root, start from its parent and swap the two `withRecursive()` arguments: `withRecursive(rcKeyName, pkName)` joins each next row on `rcKeyName = <previous row>.pkName`, so `withRecursive('Id', 'parent_id')` follows `parent_id` upwards. The rows come back in no particular order.

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';

@Connection('default')
@Model('categories')
export class Category extends ModelBase<Category> {
  @Primary()
  public Id: number;

  public Name: string;

  public parent_id: number | null;
}

export async function loadParentChain(node: Category): Promise<Category[]> {
  // the parent, its parent, ... up to the root; a root's chain is empty
  return await Category.query().where('Id', node.parent_id).withRecursive('Id', 'parent_id');
}
```

- The chain excludes the node itself; start from `where('Id', node.Id)` to include it.
- `node.parent_id` must have been loaded: `where('Id', undefined)` throws `InvalidArgument`.
- A cycle in `parent_id` loops until the server's recursion limit (1000 on MySQL and SQL Server; PostgreSQL and SQLite have none). The same holds for a descendant populate.

### Attach each customer's open orders with a custom query

```ts sample
import { Connection, Model, ModelBase, Primary, Query, Relation } from '@spinajs/orm';

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  public customer_id: number;

  public Status: string;
}

@Connection('default')
@Model('customers')
export class Customer extends ModelBase<Customer> {
  @Primary()
  public Id: number;

  @Query<Customer, Order>(
    (customers) => Order.query().whereIn('customer_id', customers.map((c) => c.Id)).where('Status', 'open'),
    (customer, orders) => orders.filter((o) => o.customer_id === customer.Id),
  )
  public OpenOrders: Relation<Order, Customer>;
}

export async function customersForDashboard(): Promise<Customer[]> {
  // one query for all customers, then the mapper splits the rows per customer
  return await Customer.query().populate('OpenOrders');
}
```

### Add behaviour to a relation list

```ts sample
import { BelongsTo, Connection, HasMany, Model, ModelBase, OneToManyRelationList, Primary, SingleRelation } from '@spinajs/orm';

@Connection('default')
@Model('order_lines')
export class OrderLine extends ModelBase<OrderLine> {
  @Primary()
  public Id: number;

  public order_id: number;

  public Price: number;

  public Quantity: number;

  @BelongsTo('Order', 'order_id')
  public Order: SingleRelation<Order>;
}

export class OrderLineList extends OneToManyRelationList<OrderLine, Order> {
  public get Total(): number {
    return this.reduce((sum, line) => sum + line.Price * line.Quantity, 0);
  }
}

@Connection('default')
@Model('orders')
export class Order extends ModelBase<Order> {
  @Primary()
  public Id: number;

  // the declared class is not `Relation`, so the factory uses OrderLineList as-is
  @HasMany(OrderLine, { foreignKey: 'order_id' })
  public Lines: OrderLineList;
}

export async function orderTotal(orderId: number): Promise<number> {
  const order = await Order.where('Id', orderId).populate('Lines').firstOrFail();
  return order.Lines.Total;
}
```

### Mark a relation as virtual

A virtual relation is a `Relation` subclass whose `populate()` loads the data itself. It runs once per owner.

```ts
@Virtual(RecentInvoices)
public Invoices: RecentInvoices;

// RecentInvoices extends Relation<Invoice, Customer> and implements populate(), sync() and update()
```

## Related

- [Models](./02-models.md): `@Primary`, `@Hidden`, `@SoftDelete` and descriptor inheritance that relations read.
- [Model API](./03-model-api.md): `where()`, `query()`, `getOrFail()`, `attach()` and `dehydrateWithRelations()`.
- [Converters and hydration](./04-converters-and-hydration.md): `OneToOneRelationHydrator`, `OneToManyRelationHydrator`.
- [Query builder](./05-query-builder.md#joins): joins; [Filtering](./28-filtering.md): `whereOnJoin()`; [Query middlewares](./30-query-middlewares.md): `QueryMiddleware`, `IQueryMiddleware`.
- [Unit of work](./07-unit-of-work.md): how `save()` persists relation changes and applies `OrphanPolicy`.
- [Transactions](./08-transactions.md): the transaction `sync()`, `update()` and `SingleRelation.set()` run in.
- [JSON schema](./11-json-schema.md): how relations appear in a model's schema.
- [Discrimination maps](./14-discrimination-maps.md): which populates create the mapped class of a related row.
- [`@spinajs/orm-http` filtering](../orm-http/03-filtering.md): `exists` / `n-exists` filters built on `whereExist()`.
- [`@spinajs/orm-sql`](../orm-sql/README.md): compiles the joins and `EXISTS` sub-queries.
