# Connection

A connection entry says where PGlite keeps the database (in memory, in a data directory, or as a copy of a snapshot), which schema it runs in, and how long a statement waits for the session.

## Configuration

Keys under `db.Connections[]`. `IPgliteDriverOptions` types `Options`.

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `db.Connections[].Driver` | `string` | required | `orm-driver-pglite`, or the string of a subclass | Selects `PgliteOrmDriver`. |
| `db.Connections[].Name` | `string` | required | unique name | Connection name for `@Connection()` and logs. |
| `db.Connections[].Filename` | `string` | in memory | a directory, `:memory:` | Data directory of the database, passed to PGlite as written: placeholders such as `${env:NAME}` are not expanded. The parent directory must exist. Two processes on one directory are not supported. |
| `db.Connections[].Options.Schema` | `string \| string[]` | server default; `public` with `Shared` | one name, or a search path in order | One name is created when missing and becomes the `search_path`. A list becomes the `search_path`; nothing is created. |
| `db.Connections[].Options.LoadDataDir` | `string \| Blob` | unset | a `dumpDataDir()` tarball: its path, or the `Blob` | The database starts as a copy of it. With `Filename`, only into a directory that holds no database: a second start fails with `Database already exists, cannot load from tarball`. |
| `db.Connections[].Options.RelaxedDurability` | `boolean` | `false` | | `true`: a statement does not wait for the file system flush. A crash can lose the last writes. |
| `db.Connections[].Options.Shared` | `string` | unset | instance name | Shares one in-memory instance between connections; see [One instance, many schemas](03-snapshots-and-shared-instances.md#one-instance-many-schemas). `Filename`, `LoadDataDir` and `RelaxedDurability` are ignored. |
| `db.Connections[].Pool.AcquireTimeout` | `number` | `10000` | ms | How long a statement waits for the one session. |
| `db.Connections[].Resilience.HealthCheckInterval` | `number` | `30000` | ms, `0` disables | Interval of the health probe; see [Observability and resilience](../orm/13-observability-and-resilience.md#health-probe). |
| `db.Connections[].Migration.*` | object | | | See [Migrations](../orm/10-migrations.md#configuration). |

The keys of a server connection change nothing here: `Host`, `Port`, `User`, `Password`, `Database`, `SSH`,
`Pool.Min`, `Pool.Max`, `Pool.IdleTimeout`, `Options.CancelAbandonedStatements` and the retry keys of `Resilience`.

## Related

- [Snapshots and shared instances](03-snapshots-and-shared-instances.md): what `LoadDataDir` and `Shared` do.
- [Differences from a server](02-differences-from-a-server.md): why there is one session, and what waits for it.
- [Connections](../orm/01-connections.md): the `db.Connections` keys every driver shares.
