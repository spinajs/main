# Apply a changed setting without a restart

Mark an exposed option `watch: true`, which sets the `Watch` column of its row, and the package polls the row. When an operator changes `Value`, the new value is written into the live configuration, and every `@Config` property and `Configuration.get()` call returns it on the next read. No reload, no restart.

## When to use

- A feature flag must turn on or off while the app runs.
- A rate limit, timeout or threshold needs tuning during an incident.
- Your own admin action writes a setting and must apply it at once.

## What you need

- Packages: `@spinajs/di`, `@spinajs/configuration`, `@spinajs/configuration-db-source`
- The setup of [Keep settings in the database for operators to change](01-settings-operators-can-change.md): connections, the migrated `configuration` table, an exposed option.

## Steps

1. Add `watch: true` to the option's `exposeOptions`. It seeds the `Watch` column when the row is inserted; for a row that already exists, set `Watch` to `1` in the database.
2. Optionally set the poll interval by registering `{ value: <ms> }` under `CONFIG_WATCH_INTERVAL` before the `Orm` resolves. Without it the poll runs every 3 minutes.
3. Read the value through the `@Config` property or `Configuration.get()` each time you need it. Do not copy it into a field.
4. After your own code changes a watched row, call `refreshWatched()` on the bootstrapper singleton to apply it now instead of at the next tick.

```ts sample
import { DI } from '@spinajs/di';
import { Config, CONFIG_WATCH_INTERVAL } from '@spinajs/configuration';
import { DbConfig, DbConfigSourceBotstrapper, SHARED_SCOPE } from '@spinajs/configuration-db-source';

DI.register({ value: 30_000 }).asValue(CONFIG_WATCH_INTERVAL.key);

export class CheckoutSettings {
  @Config('features.checkoutV2', {
    defaultValue: false,
    expose: true,
    exposeOptions: { type: 'boolean', group: 'features', label: 'Checkout v2', watch: true },
  })
  public CheckoutV2: boolean;

  @Config('checkout.maxItems', {
    defaultValue: 50,
    expose: true,
    exposeOptions: { type: 'number', group: 'checkout', label: 'Max items per order', meta: { min: 1, max: 500 }, watch: true },
  })
  public MaxItems: number;
}

export async function setCheckoutV2(enabled: boolean): Promise<void> {
  const row = await DbConfig.where('Slug', 'features.checkoutV2').where('Scope', SHARED_SCOPE).first();
  if (!row) {
    throw new Error('features.checkoutV2 is not in the configuration table yet');
  }

  row.Value = enabled;
  await row.update();

  const bootstrapper = await DI.resolve(DbConfigSourceBotstrapper);
  await bootstrapper.refreshWatched();
}
```

A change made by someone else (an admin endpoint, a SQL console) reaches `CheckoutV2` and `MaxItems` within 30 seconds plus the query time.

## How it works

1. When the table exists, `DbConfigSourceBotstrapper` sweeps the exposed options and starts a timer, whether or not any option declares `watch: true`. The sweep starts on `di.resolved.Orm` or `orm.migrated`, or from `bootstrap()` itself when the `Orm` is already resolved. It reads `CONFIG_WATCH_INTERVAL` once, at that moment.
2. Each tick runs `refreshWatched()`: one `SELECT` of the table, kept in memory to the rows whose `Watch` and `Exposed` flags are set. Each kept row's `Value` is read as its `Type`.
3. A row whose value differs from the configuration is written with `Configuration.set()`, which checks it against the module's configuration schema. A row of a configuration branch is written with `setBranch()` instead; see [Give a configuration branch its own value](03-branch-values-from-the-database.md).
4. The next tick is scheduled only after the current one settles, so a slow query never piles up. The timer runs in the `DbConfigWatcher` service, so disposing the container stops it, before the `Orm` closes; `await DI.resolve(DbConfigWatcher).dispose()` stops it by hand.

See [Watching options](../03-watching-options.md) for the full flow.

## Variations

- **Act on one changed value.** Listen to `CONFIGURATION_DB_CHANGED_EVENT` (`'configuration.db.changed'`) with `DI.on`; the poll emits it with `(slug, previous, next)` for each shared value it changed, and no subclass is needed. Listeners are not awaited, so an async one catches its own rejection; see [Watching options](../03-watching-options.md#important-behaviour).
- **Act after each poll.** Subclass `DbConfigSourceBotstrapper`, override `refreshWatched()`, call `super.refreshWatched()` and then rebuild what depends on the values (a mail transport, a client pool); see [Customizing the bootstrapper](../09-customizing-the-bootstrapper.md). Register the subclass `.as(DbConfigSourceBotstrapper)` as well, or `DI.resolve(DbConfigSourceBotstrapper)` in `setCheckoutV2()` builds a separate instance that is not the one the timer runs.
- **Watch an option registered later.** An option registered after the first sweep (a lazily imported service) gets its row with `Watch` taken from its `watch` flag when it registers, and the running timer polls it from the next tick.

## Pitfalls

- **The `Watch` column decides what is watched.** `watch: true` in code only seeds the column when the row is inserted. Set `Watch` to `1` or `0` in the database to start or stop polling a row; the next tick follows it.
- **A copied value never changes.** `private readonly limit = this.MaxItems;` keeps the startup value. Read the property where you use it.
- **A refused value keeps the old one.** When the schema refuses a polled value, the option keeps its previous value and one error is logged. The row is tried again only after its `Value` or `Type` changes, so fix the row, not the app.
- **The interval is read when the timer starts.** Register `CONFIG_WATCH_INTERVAL` before the `Orm` resolves; a later registration takes effect when the timer starts again (a new `bootstrap()`, or the next process start).
- **`new DbConfigSourceBotstrapper()` runs no timer.** A fresh instance polls only when you call `refreshWatched()` on it. Resolve the singleton from DI.
- **Every tick is a query.** Keep the interval in seconds or minutes, not milliseconds.

## See also

- [Watching options](../03-watching-options.md)
- [Customizing the bootstrapper](../09-customizing-the-bootstrapper.md)
- [Running under authz](../06-running-under-authz.md): the poll runs as `SYSTEM` when the table is guarded
- [Keep settings in the database for operators to change](01-settings-operators-can-change.md)
