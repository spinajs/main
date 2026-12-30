# Watching options

A row of the `configuration` table whose `Watch` column is set is polled. When its `Value` changed, the new value is written into the live configuration, so `@Config` properties and `Configuration.get()` return it without a restart.

The column decides, not the code. `exposeOptions.watch` only seeds `Watch` when the row is inserted; after that an admin turns watching on or off for a row by writing the column, and the next poll follows it.

## How it works

1. When the `configuration` table is ready, `DbConfigSourceBotstrapper` sweeps the exposed options into it and starts the watch timer. The timer starts whether or not any option declares `watch: true`. The sweep starts on `di.resolved.Orm` or `orm.migrated`, or from `bootstrap()` itself when the `Orm` is already resolved at that point: an application that resolves the `Orm` before its bootstrappers run gets its exposed options written and the watch started from `bootstrap()`. See [Exposing options](02-exposing-options.md).
2. `startWatchTimer()` reads the `__config_watch_interval__` DI value once. A missing or `0` value means 3 minutes (180 000 ms).
3. Each tick calls `refreshWatched()`: `DbConfig.select().asRaw()`, as `SYSTEM` ([Running under authz](06-running-under-authz.md)). Rows whose `Watch` or `Exposed` flag is not set are dropped in memory, so the filter does not depend on how a driver stores booleans. A row whose `Scope` is not valid or whose `Slug` starts with `$branches` is dropped with a warning, once. The rows are read raw, so a row that is not watched is never converted.
4. For each kept row, `DbConfigValueConverter.fromDB()` turns the stored `Value` text into a value of the row's `Type`. A row that holds a reference is left alone, see [Important behaviour](#important-behaviour). A shared row is compared with the live value by `isConfigValueEqual(configuration.get(row.Slug), value)`; `DateTime` values compare by instant, arrays and objects deeply. A row of a branch is written with `Configuration.setBranch(row.Scope, row.Slug, value)`.
5. A changed shared value is written with `Configuration.set(row.Slug, value)`, and the root DI container emits `configuration.db.changed` (`CONFIGURATION_DB_CHANGED_EVENT`) with `(slug, previous, next)`; `next` is the value read back from the configuration, after its schemas applied. When `next` equals `previous` (a `json` row whose stored value the schemas complete is written again on every poll), no event is emitted. A value that cannot be read as its `Type`, or that the configuration refuses, is skipped and the poll goes on with the next row; that row is not tried again until its `Value` or `Type` changes.
6. The next tick is scheduled only after this one settles, so a slow query never overlaps the next. Database errors are logged as `Failed to refresh watched config values from db` and the timer keeps going.
7. The timer belongs to the `DbConfigWatcher` service, because `Container.dispose()` reaches only `Service` instances. The bootstrapper resolves the watcher in the container that resolved the `Orm`, when the sweep starts the timer, so it comes after the `Orm` in that container's cache. `Container.dispose()` disposes services in reverse resolution order: it disposes the watcher first, which ends the timer and waits for a poll in flight, and closes the `Orm` after that. A watcher runs one timer at most: a sweep that runs again (after a failed one) replaces the timer instead of adding a second.
8. The timer does not keep the process alive: a script or worker that ends without `DI.dispose()` exits while an option is watched, and a server stays up because of its own listeners.

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| DI value `__config_watch_interval__` | `number` (ms) | `180000` | any positive number | Delay between two polls. Read once, when the table is ready. |
| `exposeOptions.watch` on `@Config` | `boolean` | `false` | `true`, `false` | Written to the `Watch` column when the row is inserted. An existing row keeps its `Watch`. |
| `Watch` column of a row | `boolean` | from `exposeOptions.watch` | `0`, `1` | `1` polls the row, `0` leaves it out of the poll. |

```ts
// before Orm resolves: poll every 30 seconds
DI.register({ value: 30_000 }).asValue('__config_watch_interval__');
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Poll interval | DI value `'__config_watch_interval__'`, shape `{ value: number }` | not registered (180 000 ms) | any number of milliseconds | `DI.register({ value: ms }).asValue('__config_watch_interval__')` before `Orm` resolves. |
| Poll | `DbConfigSourceBotstrapper.refreshWatched()`, public method of the singleton bootstrapper | runs on the timer | call it yourself | `(await DI.resolve(DbConfigSourceBotstrapper)).refreshWatched()` forces a poll now; see the example below. When a subclass replaced the bootstrapper, resolve the subclass instead, or register it `.as(DbConfigSourceBotstrapper)` so this call reaches it. Subclassing: [Customizing the bootstrapper](09-customizing-the-bootstrapper.md). |
| Change event | DI event `CONFIGURATION_DB_CHANGED_EVENT` (`'configuration.db.changed'`) on the root container, listener `(slug: unknown, previous: unknown, next: unknown)`; narrow the arguments, `DI.on` takes `(...args: unknown[]) => void` | emitted by `refreshWatched()` after it wrote a changed shared value | none | `DI.on(CONFIGURATION_DB_CHANGED_EVENT, (slug, previous, next) => ...)`; see [Customizing the bootstrapper](09-customizing-the-bootstrapper.md#rebuild-the-mail-transport-after-the-smtp-host-changed). |
| Watch timer | `DbConfigWatcher`, a `SyncService`, `@Injectable()`, one instance per DI container; `start(poll, intervalMs)` runs the timer, `untilDisposed()` returns the check a poll asks before it writes, `Disposed` tells whether `dispose()` was called, `dispose()` ends the watch | `DbConfigWatcher` | a subclass of `DbConfigWatcher` | Stop the watch with `await DI.resolve(DbConfigWatcher).dispose()`; the container's `dispose()` does it by itself. Replace it with `DI.register(MyWatcher).as(DbConfigWatcher)` before `Orm` resolves, where `MyWatcher` extends `DbConfigWatcher`: override `start()` and call `super.start()` with your own interval or a wrapped `poll`. A timer of your own is yours to end: a second `start()` replaces it, `start()` does nothing while `Disposed` is true, and your `dispose()` stops it, waits for its poll and calls `super.dispose()`. Do not resolve or inject it before the `Orm`: the bootstrapper's own resolve is what puts it after the `Orm`. |
| Change comparison | `isConfigValueEqual(a, b)`, exported function | lodash `isEqualWith` plus `DateTime` instant comparison | none | Not pluggable; call it in your own code to compare config values the same way. |

## Important behaviour

- **The `Watch` column decides what is watched.** A row with `Watch` = `1` is polled although the code declares no `watch`; a row with `Watch` = `0` is not, although the code declares `watch: true`. The change takes effect on the next tick, without a restart.
- **`watch` in code seeds the column once.** A `watch` flag changed in code in a later release reaches only rows inserted from then on. Update existing rows in a migration to change them.
- **Rows no code declares are polled too.** The poll reads the table, not the options the running code declared: a watched, exposed row left over from a removed option is still written into the configuration. Clear its `Watch` or `Exposed` flag, or delete it.
- **The timer always runs.** Once the table is ready there is one query per interval, even when no row is watched, until the watcher is disposed.
- **Disposing the watcher ends the watch until the next `bootstrap()`.** After `dispose()` no poll is scheduled. A later sweep (a migration signal, or a sweep after a failed one) still writes the exposed rows, but starts no timer.
- **A poll in flight applies nothing once the watcher is disposed.** This holds for a poll started by the timer or by hand, also when `bootstrap()` runs before its query returns. The same happens when the container is disposed.
- **The promise of `dispose()` settles once a poll the timer was running has finished.** From then on nothing of the earlier polls is applied, and no `configuration.db.changed` is raised for them. If you do not await it, the poll in flight may still run its own code to the end.
- **A `refreshWatched()` you call after `dispose()` polls and applies as usual.**
- **A new `bootstrap()` watches again.** It drops a disposed watcher from the cache. When the `Orm` is already resolved, as in a running application, it sweeps at once and starts a fresh timer; otherwise the next `Orm` resolve or migration run does. A timer that replaces a running one waits for that timer's poll in flight before it counts down, so two polls never overlap.
- **Resolved before the `Orm`, the watcher is disposed after it.** If application code resolves or injects `DbConfigWatcher` before the `Orm` resolves, the container closes the `Orm` first. A poll in flight then fails, is logged as `Failed to refresh watched config values from db` and applies nothing; the dispose still completes.
- **Container dispose waits for a poll in flight.** During a database outage it waits as long as that query takes to fail.
- **An `Orm` in a child container starts no timer.** The bootstrapper listens on the root container, so it does not hear an `Orm` resolved in a child.
- **The interval is read when the timer starts.** Changing `__config_watch_interval__` after the exposed options were swept into the table does nothing until the timer starts again (a new `bootstrap()`, or the next process start).
- **One query per tick.** The whole `configuration` table is read with a single query and filtered on `Watch` and `Exposed` in memory.
- **Hidden rows are not polled into the config.** A watched row with `Exposed` = `0` is skipped until the flag is set again.
- **Polled values are validated.** A `Value` that cannot be read as the row's `Type` (for example malformed JSON in a `json` row) is refused like a value that fails validation. `Configuration.set()` checks a polled value against the configuration schemas of its module. A refused value is not applied: the option keeps its previous value, and the other rows of the same poll are still applied. The refusal is logged once per slug and cause as `Watched config value <slug> from db was refused, the previous value stays`, next to the `Invalid configuration at ...` line `Configuration` logs for a value its schemas refuse. The refused row is tried again only when its `Value` or `Type` changes, so later ticks log nothing and correcting the row in the database is enough. A row that is not watched or not exposed is never converted, so its content cannot stop the poll. A schema that would accept the same value, registered after the refusal, takes effect only once the row is written again.
- **A watched reference keeps its loaded value.** The poll leaves a row alone, shared or of a branch, when its value is a reference such as `aws-secrets://prod/mail` whose protocol is registered, or a `json` value with one at any depth. The value loaded at the start stays, and no event is emitted. The poll applies no field of such a `json` row until the next start or `Configuration.load()`. A row that changes to a reference, or to another one, while the application runs keeps its old value too: the next start or `Configuration.load()` loads the reference. The poll logs `Watched config row <slug> (<scope>) holds a reference: the loaded value stays until the next start` once per stored text, so also once after each start. A row that changes from a reference to a plain value is applied as usual.
- **A watched `json` row replaces the whole object on a poll.** Leave `Watch` off for it when another row or a config file sets a key below it. For a row of a branch this also hides the shared keys of that object, so leave `Watch` off for a `json` row of a branch that does not hold every key.
- **The poll applies rows one by one.** Unlike the start, it does not check the rows of a section together, so of two watched rows that are valid only together it can refuse one or both: over `min: 10, max: 20` it refuses `min = 30` when that row comes before `max = 40`, and does not try it again until the row changes. A restart or `Configuration.load()` takes both. For values that change together use one row of type `json` whose `Slug` is the section, for example `heatpump` with `{ "min": 30, "max": 40 }`. The poll replaces the whole section with that value, so the row must hold every key that must not fall back to its default.
- **The change event comes from the poll only.** `configuration.db.changed` is emitted once per shared value the poll changed, after `Configuration.set()` accepted it. A refused or unchanged row, a row of a branch, the start-up load, a late registration and your own `Configuration.set()` emit nothing.
- **A listener that throws does not stop the poll.** The failure is logged as `A listener of configuration.db.changed failed for <slug>`; the value stays applied and the poll goes on with the next row. The container stops at the throwing listener, so listeners registered after it miss that one change.
- **Listeners are not awaited.** `DI.emit` ignores what a listener returns, so the poll goes on while an async listener runs. An async listener must catch its own rejection; an uncaught one is an unhandled rejection, which ends a Node process by default.
- **`previous` and `next` are for reading.** `next` is the value the configuration holds after the change; for an object it is that very object, so mutating it changes the configuration without validation. Copy a value to keep it.
- **One configuration is updated.** The poll writes into the `Configuration` of the container that resolved the `Orm`.
- **Changes are eventually visible.** A change shows up after at most one interval plus the query time.

## Best practices

- Watch only options code reads on every use (`@Config` getters, `Configuration.get()` per call). A value copied into a field at startup never sees the update.
- Keep the interval in seconds or minutes. Every tick is a database query.
- After an admin write in your own code, call `refreshWatched()` instead of waiting for the next tick.

## Patterns and antipatterns

```ts
// Don't: the value is copied once, so a watched change never reaches the client
export class PaymentClient {
  @Config('payments.timeoutMs', { defaultValue: 5000, expose: true, exposeOptions: { type: 'number', watch: true } })
  protected TimeoutMs: number;

  private readonly timeout = this.TimeoutMs;
}

// Do: read the decorated property each time it is needed
export class PaymentClient {
  @Config('payments.timeoutMs', { defaultValue: 5000, expose: true, exposeOptions: { type: 'number', watch: true } })
  protected TimeoutMs: number;

  public requestOptions() {
    return { timeout: this.TimeoutMs };
  }
}
```

## Examples

### Turn a feature flag on without a restart

```ts sample
import { DI } from '@spinajs/di';
import { Config } from '@spinajs/configuration';
import { DbConfig, DbConfigSourceBotstrapper } from '@spinajs/configuration-db-source';

DI.register({ value: 30_000 }).asValue('__config_watch_interval__');

export class CheckoutFlags {
  @Config('features.checkoutV2', {
    defaultValue: false,
    expose: true,
    exposeOptions: { type: 'boolean', group: 'features', label: 'Checkout v2', watch: true },
  })
  public CheckoutV2: boolean;
}

export async function enableCheckoutV2(): Promise<void> {
  // boolean rows are stored as 'true' / 'false'; '1' would read back as false
  await DbConfig.update({ Value: 'true' }).where('Slug', 'features.checkoutV2');

  // apply now instead of waiting up to 30 s for the next tick
  const bootstrapper = await DI.resolve(DbConfigSourceBotstrapper);
  await bootstrapper.refreshWatched();
}
```

`DI.resolve(DbConfigSourceBotstrapper)` returns the same singleton the bootstrap phase ran, so `refreshWatched()` writes into the configuration its timer updates. That holds while the base class is registered, or a subclass that replaced it is registered `.as(DbConfigSourceBotstrapper)`; after a plain `DI.unregister(DbConfigSourceBotstrapper)` for a subclass, resolve the subclass or add that registration, see [Customizing the bootstrapper](09-customizing-the-bootstrapper.md#how-it-works).

### Stop the watch and start it again

A maintenance job pauses the poll while it rewrites many rows, then lets the application watch again.

```ts sample
import { DI } from '@spinajs/di';
import { DbConfigSourceBotstrapper, DbConfigWatcher } from '@spinajs/configuration-db-source';

export async function withoutWatch(work: () => Promise<void>): Promise<void> {
  // settles once a poll in flight has finished; nothing of it is applied afterwards
  await DI.resolve(DbConfigWatcher).dispose();

  await work();

  // the Orm is resolved, so bootstrap() sweeps at once and starts a fresh timer
  const bootstrapper = await DI.resolve(DbConfigSourceBotstrapper);
  await bootstrapper.bootstrap();
}
```

`DI.resolve(DbConfigSourceBotstrapper)` reaches the bound bootstrapper while the base class is registered, or a subclass that replaced it is registered `.as(DbConfigSourceBotstrapper)`; otherwise resolve the subclass, see [Customizing the bootstrapper](09-customizing-the-bootstrapper.md#how-it-works).

Disposing the container ends the watch by itself: there is nothing to stop at shutdown.

### Start watching an option without a deploy

The option was declared without `watch`, so its row was inserted with `Watch` = `0`. Setting the column is enough; the next tick polls it.

```ts sample
import { DbConfig } from '@spinajs/configuration-db-source';

export async function watchExportBatchSize(): Promise<void> {
  await DbConfig.update({ Watch: true }).where('Slug', 'orders.export.batchSize');
}
```

## Related

- [Exposing options](02-exposing-options.md): how a row and its `Watch` column are inserted.
- [Entry types and the value converter](04-entry-types-and-converter.md): the text form to write for each type.
- [Running under authz](06-running-under-authz.md): the poll runs as `SYSTEM`.
