# Extending the driver

Subclass `PgliteOrmDriver` to prepare the database or to change what the driver registers. The pool adapter is exported for a test that opens PGlite itself.

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| PGlite driver | `'orm-driver-pglite'`, new instance per connection, registered by the import | `PgliteOrmDriver` | none shipped | Subclass with an `@Injectable('<string>')` of its own and use that string in `Driver`; or `DI.register(MyDriver).as('orm-driver-pglite')` before the `Orm` resolves. |
| Compilers, converters, quoters | the tokens of the postgres driver, in `driver.Container` | the postgres driver's | | Register after `super.resolve()`; see [What the driver registers](../orm-postgres/06-extending-the-driver.md#what-the-driver-registers). |

`PgliteOrmDriver` overrides `connect()`, `disconnect()`, `resolve()`, `supportedFeatures()`, `isRetryableError()`,
`executeStreamOnDb()` and `optionsForSchemas()` of `PostgresOrmDriver`, and adds `dumpDataDir()`. The members that build
a `pg` pool (`poolConfig()`, `openDedicatedClient()`) are not used: they
would connect to a server.

## Driver: custom implementation

Override `connect()` to prepare the database before the first migration or query. There is one session, so a `SET` made
there holds for every statement; with `Options.Shared` it holds for every connection on the instance.

```ts sample
import { Injectable, NewInstance } from '@spinajs/di';
import { OrmDriver } from '@spinajs/orm';
import { PgliteOrmDriver } from '@spinajs/orm-pglite';

/** The production server has the uuid-ossp extension; PGlite does not, and the migrations call its function. */
@Injectable('orm-driver-pglite-uuid')
@NewInstance()
export class UuidPgliteDriver extends PgliteOrmDriver {
  public async connect(): Promise<OrmDriver> {
    await super.connect();
    await this.schema().raw(`CREATE OR REPLACE FUNCTION uuid_generate_v4() RETURNS uuid LANGUAGE sql AS 'SELECT gen_random_uuid()'`);

    return this;
  }
}
```

## The pool adapter

The postgres driver talks to a `pg.Pool`. These exports give it one over a PGlite session. An application does not need
them; a test that opens PGlite itself may.

| Export | What it is |
| --- | --- |
| `PglitePool(db, parsers, acquireTimeout)` | One client at a time, in request order. `connect(searchPath?)`, `dumpDataDir()`, `end()`; `totalCount` is always 1, `idleCount` is 0 or 1, `waitingCount` is the queue. `poolMetrics()` reads these |
| `PglitePoolView(pool, searchPath, onEnd)` | One connection's handle on a shared `PglitePool`: every lease runs in its search path, and `end()` lets go instead of closing |
| `PglitePoolClient` | One lease: `query(text, params?)` and `release(destroy?)`. A second `release()` throws. `release(true)` or `release(err)` rolls the session back |
| `PgliteQueryResult` | What `query()` resolves with: `rows`, `rowCount`, `command`, `fields`. Several statements without values resolve with one result each |
| `pgCompatibleParsers(db)` | The postgres driver's type parsers in PGlite's form, for every built-in type and for the arrays of your own types |

## Related

- [Extending the driver](../orm-postgres/06-extending-the-driver.md): every token the postgres driver registers. This driver registers all of them except the migration lock.
- [Customizing dialect compilers](../orm-postgres/07-customizing-dialect-compilers.md): replace a compiler, on PGlite too.
- [Connection](01-connection.md): the `Driver` string that selects your subclass.
