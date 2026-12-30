# @spinajs/email-verification-orm

For editing this package. Behaviour and tables:
[docs/email-verification-orm/README.md](../../docs/email-verification-orm/README.md). Read "Store rules" in
[the guide of email-verification](../email-verification/CLAUDE.md#store-rules) first. A mistake here loses list entries.

## Test

From `packages/email-verification-orm`, one file or one test: `npx mocha test/orm-store.test.ts --grep "<name>" --bail`.

- It runs on in-memory SQLite only. Affected-row counts decide the compare-and-set, so try a change to `swap()` or
  `upsert()` on MySQL or PostgreSQL by hand.
- Test a failing write with `failStatement` (`orm-store.test.ts`): it can fail before or after the statement ran.

## Invariants

- **No transaction protects a list write; the order does**: fill the new generation, move the pointer, write the
  version, delete the old rows.
- **After an error on the pointer update, keep the new rows** for the sweep. The update may still land, and deleting
  them would empty a live source.
- **The store and every migration must use the same connection.** `@Migration(DEFAULT_ORM_CONNECTION)` alone ignores
  `emailVerification.orm.connection`, which the store reads; today only the getter below the first migration follows it.
- **A missing connection fails the query, not `resolve()`.** `EmailVerification` resolves the store at the first check:
  an error there would refuse every sign-up.

## Old patterns

They break the rules of `using-di` and `using-configuration`. Do not copy them: `ormConnection()` in `connection.ts`
and the `Connection` getter set on the migration (other packages use a fixed name and `db.Aliases`).
