# `@spinajs/orm-mysql`

The MySQL / MariaDB dialect driver for [`@spinajs/orm`](../orm), built on
[`@spinajs/orm-sql`](../orm-sql). Ships two drivers: `MySqlOrmDriver`, and `MySqlSSHOrmDriver`
which tunnels the connection over SSH.

## Install

```bash
npm install @spinajs/orm @spinajs/orm-mysql @spinajs/log
```

## Usage

```ts
import { DI } from '@spinajs/di';
import { Orm } from '@spinajs/orm';
import { MySqlOrmDriver } from '@spinajs/orm-mysql';
import '@spinajs/log'; // Orm needs a registered logger to boot

DI.register(MySqlOrmDriver).as('orm-driver-mysql');
// fails on pending migrations: run `npx spinajs migrate-up` first
await DI.resolve(Orm);
```

```ts
// configuration
{
  db: {
    DefaultConnection: 'mysql',
    Connections: [
      {
        Name: 'mysql',
        Driver: 'orm-driver-mysql',
        Host: '127.0.0.1',
        Port: 3306,
        User: 'app',
        Password: 'secret',
        Database: 'app',
        Encoding: 'utf8mb4',
        Pool: { Min: 2, Max: 20 },
      },
    ],
  },
}
```

## What is distinctive

- **Keys of inserted rows come from `LAST_INSERT_ID()`**, by the driver's own rule
  (`MysqlServerResponseMapper.insertedKeys()`). For a plain multi-row `INSERT ... VALUES` InnoDB
  reserves one block and reports its first value, so row k gets
  `LAST_INSERT_ID() + k * auto_increment_increment`; the driver follows each connection's step
  through the server's session tracker. `INSERT IGNORE`, `REPLACE` and `ON DUPLICATE KEY UPDATE`
  report a key for a single row only when the OK packet proves which row was written. See
  [Inserts and generated keys](../../docs/orm-mysql/04-inserts-and-generated-keys.md).
- **No `RETURNING`** — `InsertQueryBuilder.returning()` throws `NotSupported` rather than
  silently doing nothing.
- **Database events are supported**, and **all four isolation levels** are honoured.
- **Retries are suppressed inside a transaction** — replaying a statement after reconnecting
  would apply it outside the transaction.
- **DDL is not transactional.** `Migration.Transaction.Mode = PerMigration` cannot roll back a
  `CREATE TABLE`.

## SSH tunnelling

```ts
DI.register(MySqlSSHOrmDriver).as('orm-driver-mysql-ssh');
```

```ts
{
  Name: 'remote',
  Driver: 'orm-driver-mysql-ssh',
  Host: '10.0.0.5', Port: 3306,
  User: 'app', Password: 'secret', Database: 'app',
  SSH: { Host: 'bastion.example.com', Port: 22, User: 'deploy', PrivateKey: '/home/deploy/.ssh/id_rsa', HostFingerprint: 'SHA256:...' },
}
```

No local port is opened. The private key must be unencrypted. Without `HostFingerprint` the driver accepts every host key
of the bastion and logs a warning; see [SSH tunnel](../../docs/orm-mysql/02-ssh-tunnel.md).

## Documentation

Full documentation lives in **[docs/orm-mysql](../../docs/orm-mysql/README.md)**.

| | Page |
| --- | --- |
| 01 | [Connection](../../docs/orm-mysql/01-mysql-driver.md) |
| 02 | [SSH tunnel](../../docs/orm-mysql/02-ssh-tunnel.md) |
| 03 | [Transactions](../../docs/orm-mysql/03-transactions.md) |
| 04 | [Inserts and generated keys](../../docs/orm-mysql/04-inserts-and-generated-keys.md) |
| 05 | [Table reflection](../../docs/orm-mysql/05-table-reflection.md) |
| 06 | [Schema, views and events](../../docs/orm-mysql/06-schema-views-and-events.md) |
| 07 | [Set membership and literal quoting](../../docs/orm-mysql/07-set-membership-and-literals.md) |
| 08 | [Extending the driver](../../docs/orm-mysql/08-customizing-the-dialect.md) |

## Development

```bash
docker compose --profile test up -d mysql  # from the repo root
npm test                                   # mysql.test.ts needs the server
npm run test:integration                   # runs `docker restart` on that container
```

The container publishes MySQL on host port **13306**, deliberately not 3306, so it cannot collide
with a locally installed MySQL. Override with `ORM_TEST_MYSQL_PORT`, which moves the published
port and every suite together. See the [repository README](../../README.md).
