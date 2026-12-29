# Reach MySQL through an SSH bastion

Some databases sit in a private network that only a bastion host can reach. `MySqlSSHOrmDriver` (`orm-driver-mysql-ssh`) opens one SSH connection to the bastion and runs every pooled `mysql2` connection over its own forwarded channel. No local port is opened and no separate tunnel process is needed.

## When to use

- A reporting or legacy database is reachable only through a jump host.
- A developer machine or a CI job needs to read a database in a private network.

## What you need

- Packages: `@spinajs/orm`, `@spinajs/orm-mysql`, `@spinajs/configuration`
- A bastion that accepts key authentication and allows TCP forwarding for its SSH user.
- An unencrypted private key file on the machine that runs the application.
- A connection set up as in [Connect to MySQL or MariaDB](01-connect-to-mysql.md); only the keys below differ.

## Steps

1. Add a second connection with `Driver: 'orm-driver-mysql-ssh'` and an `SSH` block. `Host` and `Port` are the database address **as the bastion sees it**, usually a private address.

```ts sample
import { FrameworkConfiguration } from '@spinajs/configuration';
import _ from 'lodash';

export class WarehouseConfiguration extends FrameworkConfiguration {
  public async resolve(): Promise<void> {
    await super.resolve();

    this.Config = _.merge(this.Config, {
      db: {
        Connections: [
          {
            Name: 'warehouse',
            Driver: 'orm-driver-mysql-ssh',
            Host: process.env.WAREHOUSE_DB_HOST ?? '10.0.0.5',
            Port: 3306,
            User: process.env.WAREHOUSE_DB_USER ?? 'report',
            Password: process.env.WAREHOUSE_DB_PASSWORD ?? '',
            Database: 'warehouse',
            Pool: { Max: 5 },
            SSH: {
              Host: process.env.BASTION_HOST ?? 'bastion.example.com',
              Port: 22,
              User: process.env.BASTION_USER ?? 'deploy',
              PrivateKey: process.env.BASTION_KEY_FILE ?? '/run/secrets/bastion_key',
              // the output of `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the bastion: SHA256:...
              HostFingerprint: process.env.BASTION_FINGERPRINT,
            },
          },
        ],
      },
    });
  }
}
```

2. Point the models that live in that database at the connection with `@Connection('warehouse')`. Everything else stays on the default connection.

```ts sample
import { Connection, Model, ModelBase, Primary } from '@spinajs/orm';
import '@spinajs/orm-mysql';

@Connection('warehouse')
@Model('monthly_revenue')
export class MonthlyRevenue extends ModelBase<MonthlyRevenue> {
  @Primary()
  public Id: number;

  public Month: string;

  // DECIMAL arrives from mysql2 as a string
  public Total: string;
}

export async function revenueOf(month: string) {
  const row = await MonthlyRevenue.where('Month', month).first();

  return row ? { month: row.Month, total: row.Total } : null;
}
```

3. Start the application as usual. `Orm` resolves the driver, connects to the bastion, and proves the pool with one connection through the tunnel.

## How it works

```mermaid
sequenceDiagram
  participant O as Orm
  participant D as MySqlSSHOrmDriver
  participant S as Bastion
  participant M as MySQL
  O->>D: resolve(): SSH block and key file checked
  O->>D: connect()
  D->>S: SSH connect with User and PrivateKey
  S-->>D: ready
  D->>S: forwardOut to Host:Port, once per pooled connection
  S->>M: TCP to Host:Port
  D->>M: test connection through the channel
  D-->>O: State Connected
```

1. `resolve()` fails the boot with `OrmException` when the `SSH` block is missing or `SSH.PrivateKey` is not an existing file.
2. `connect()` opens an `ssh2` client and builds the same `mysql2` pool as `MySqlOrmDriver`, with a `stream` function: `mysql2` calls it for every connection it opens, and each call forwards a new channel to `Host:Port`.
3. A reconnect (health probe or retry) opens a new SSH client and pool; the old client ends once the old pool has returned its connections.
4. Dialect, transactions, time zone, retries and errors are inherited from `MySqlOrmDriver`. The migration lock opens its dedicated connection through an SSH tunnel of its own.

Details: [SSH tunnel](../02-ssh-tunnel.md).

## Variations

- **Use an encrypted private key.** The `SSH` block has no key for a passphrase: subclass `MySqlSSHOrmDriver` and override `openSshClient()`; see [Tunnelled MySQL driver: custom implementation](../02-ssh-tunnel.md#tunnelled-mysql-driver-custom-implementation), which reads the passphrase from the environment.
- **Tunnel only on developer machines.** Keep the connection `Name` and set `Driver` to `orm-driver-mysql` where the database is reachable directly, leaving the `SSH` block out; the models do not change.

## Pitfalls

- **`Host: '127.0.0.1'` for a remote database.** The address is resolved on the bastion, so `127.0.0.1` means the bastion itself. Use the database's private address.
- **No `HostFingerprint`.** Every host key is accepted and the log carries a warning: a host that answers in the bastion's place receives the database credentials. Set it in production.
- **A missing key file fails startup**, not the first query. Mount the key before the process starts and keep it readable by the service user only.
- **Every statement crosses the bastion.** For a high-traffic connection prefer a direct `orm-driver-mysql` connection over a VPN or private link.

## See also

- [SSH tunnel](../02-ssh-tunnel.md)
- [Connections](../../orm/01-connections.md): the `SSH.*` keys and `@Connection`
- [Connect to MySQL or MariaDB](01-connect-to-mysql.md)
