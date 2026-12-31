# @spinajs/intl-orm

For editing this package. Behaviour and API: [docs/intl-orm/README.md](../../docs/intl-orm/README.md). A mistake writes
a translation over the default-language text of the row, which is stored nowhere else.

## Test

From `packages/intl-orm`, one file or one test:
`npx mocha --no-config --extension ts --node-option loader=ts-node/esm test/mark.test.ts --grep "<name>" --bail`.
Without `--no-config` the whole suite runs. The database is SQLite in memory, which ignores the column lengths.
`test/common.ts` has the configuration; `migrateTestDatabase()` of `@spinajs/orm/testing` builds the tables.

## The pattern for opt-in model methods

`src/row.ts` is the reference for the repository. Keep all of it. No test fails when the members move to a base class or
the hook becomes an override; `test/mark.test.ts` guards the rest:

- **The members exist only on marked models.** `extendModel()` installs them on the class with `@Translatable()`, not on
  `ModelBase`.
- **The class declares the typing, the decorator demands it.** A model extends `ModelBase` and merges
  `interface X extends TranslatableRow {}`. The parameter type of `Translatable()` refuses a class that does not.
- **`registerTranslatable(Model)` does the work**, so a model of another package can be marked without the decorator.
- **No base class and no mixin.** A model has one base class, and marks of several packages must fit on it.
- **The mark is a typed field of the model descriptor** (`RowTranslation`), not a list in a module: a subclass inherits
  it.
- **The behaviour is a `ModelHook` with `when: marked`**, never an override of `update()` or `save()`.
- **Row state is a typed property, not a column.** `fill()` cannot set `TranslationLanguage`, so a request body cannot
  choose the language of a write. (`language-ignored.test.ts`)

## Invariants

- **`@Translate()` and `@Translatable()` are two flags.** The first sets `Translatable` (selects are translated), the
  second `RowTranslation` (rows save translations). A model can have one without the other.
- **Translated columns stay out of the row's UPDATE through `heldColumns()`; the UPDATE still goes out.** Tenancy and
  authorization narrow it, and no translation is saved when it wrote no row. (`update-hooks.test.ts`)
- **`IntlQueryMiddleware` runs at 1000, after the authorization scope at 100.** (`order.test.ts`)

## Where a change reaches further

- **Class names are stored data.** `intl_resources.Resource` holds the model's class name, and the migration table the
  name `IntlOrm_2022_06_28_01_13_00`.
- **The composite key of `IntlResource` mirrors the index `intl_resources_idx`**, the conflict target of the upsert.
- **`@History()` of `orm-history` and `@Auditable()` of `audit-orm`** type and install their members the same way (they
  also add a static one), and `docs/orm/02-models.md` describes it: change them together.

## Where the language comes from

- **Services read `intl.defaultLocale` with `@Config`**, and the store from the injected container.
- **Exception to `using-di`:** `translate()` and `setLanguage()` of a row call `guessLanguage()` and `defaultLanguage()` of
  `@spinajs/intl`, which use `DI.get()`, because a row has no injection. `TranslationHook` calls `guessLanguage()` for the
  same choice. Do not call them in a new service.
