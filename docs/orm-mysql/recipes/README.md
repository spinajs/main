# orm-mysql recipes

Task-first guides to what is specific to the MySQL and MariaDB driver: connection setup, SSH tunnels, and generated keys without `RETURNING`. Models, relations, transactions and migrations work as on every driver; see the [`@spinajs/orm` docs](../../orm/README.md).

| Recipe | Use it when |
| --- | --- |
| [Connect to MySQL or MariaDB](01-connect-to-mysql.md) | You set up or tune a MySQL connection: pool, TLS, time zone, reconnects |
| [Reach MySQL through an SSH bastion](02-connect-through-ssh-bastion.md) | The database is reachable only through a jump host |
| [Get generated keys and upsert without RETURNING](03-generated-keys-and-upserts.md) | You need the ids of inserted rows, or create-or-update by a unique column |
