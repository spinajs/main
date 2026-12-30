# @spinajs/orm

For editing this package. Behaviour and API: [docs/orm/README.md](../../docs/orm/README.md), one page per feature; start
with [12-architecture](../../docs/orm/12-architecture.md). SQL text lives in `packages/orm-sql` and the drivers.

About 50 packages depend on this one, and each of the five engine drivers implements its contracts.

## Test

From `packages/orm`, one file or one test, no database:
`npx mocha --config ../orm-sqlite/.mocharc.json test/<file>.test.ts --grep "<name>" --bail`. Suite: `npm test`.

- The borrowed config is on purpose: the `spec` glob of this package's `.mocharc.json` adds the whole suite to the file
  you name.
- `npm test` first compiles the type tests in `test/types`, which pin inference and a type budget.
- A new or removed export fails `test/exports.snapshot.test.ts`. If it is wanted, rerun with
  `UPDATE_EXPORTS_SNAPSHOT=1`.
- Behaviour that needs a real engine is tested in `packages/orm-sqlite/test` (in memory, loads this package from `lib/`)
  or as a case in `packages/orm-conformance/cases`.

## Invariants

- **A new field of the select builder is lost on a clone** until `SelectQueryBuilder.clone()` copies it; a new mark on
  statements needs `cloneStatement()` in `builders/internal.ts`. Relation loads and every page of a keyset stream run on clones. State
  of another package goes to `builder.Context`, copied one level deep: replace a member, never edit it.
- **A builder method is declared twice**, on the class and on its interface in `src/interfaces.ts`, because model
  statics return `ISelectQueryBuilder`.
- **A new model static needs a throwing stub on `ModelBase` and the implementation in `MODEL_STATIC_MIXINS`**
  (`src/model.ts`). The Orm binds the second one to each registered model.
- **`queryMethod` is a prototype getter.** The builder constructor reads it before the fields of a subclass exist.
- **A new nested object or list on the model descriptor** also goes to `createDefaultModelDescriptor()` and, when its
  elements are changed in place, to `detachInheritedModelMembers()` in `src/decorators.ts`. Otherwise a subclass writes
  into the descriptor of its base class.
- **`extractModelDescriptor()` returns only what the class itself declares**, `null` for an undecorated subclass. Use
  `extractModelDescriptorInherited()` when the class may be a subclass. Do not spread a relation descriptor: its
  `PrimaryKey` can be a lazy getter.
- **`hydrate()` takes database rows, `fill()` takes application data.** Only `fill()` drops unknown keys and
  `@Guarded()` columns. A request value never reaches `hydrate()`; a new hydrator extends `ModelHydrator` or
  `ModelInputHydrator` accordingly.
- **`insertedKeys()` is all or nothing:** one key per row in insert order, or `undefined`. Never a partial list. The
  values are as the database returned them; the caller runs the column's converter.
- **Savepoints of one transaction take turns** (`src/transactions.ts`), so nested transactions under `Promise.all` are
  safe. A savepoint callback that awaits other work of its own outer transaction hangs.
- **Two copies of this package can be loaded.** Recognise a where group with `WhereQueryStatement.isGroup()`, not with
  `instanceof`.
- **The `db.*` settings have no code fallbacks:** `src/configuration-schema.ts` holds the defaults. A test configuration
  returns its values from `onLoad()`; a write to `this.Config` after `super.resolve()` drops the defaults.

## Where a change reaches further

- **The compiler reads decorators and SQL calls by name.** A new or renamed decorator, relation, migration option or
  `sql` helper also needs `packages/compiler/src/extractors/` (`models.ts`, `model-sql.ts`, `migrations.ts`, `sql.ts`).
  With `db.Models.Source: 'manifest'` the columns come from there, not from the database.
- **A new compiler or statement token needs a registration for every engine:** see `packages/orm-sql/CLAUDE.md`.
- **An engine operation that reads the catalog or runs several statements has no compiler.** It is an executor token
  that a driver registers, like `TableKeyOperations`, `SchemaOperations` and `CatalogReader`; without one the call is
  refused.
- **`src/index.ts` re-exports most files with `export *`**, so an `export` there is public API. Internal helpers go in a
  file it does not re-export, like `builders/internal.ts` or `write-guards.ts`.
- **No runtime import cycle may appear**, and one cannot be added to the baseline (`scripts/check-orm-cycles.mjs`).
  Break it through a leaf module: `model-registry.ts`, `relation-registry.ts`, `builders/internal.ts`, `symbols.ts`.
