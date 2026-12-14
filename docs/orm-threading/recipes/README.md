# orm-threading recipes

Task-first guides to `@spinajs/orm-threading`, the database-backed `Mutex`: setting it up for a cluster, locking one record across instances, and inspecting and repairing locks in the `__mutex__` table. For the lock patterns themselves (a job on one instance, in-process queues, tests), see the [threading recipes](../../threading/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Set up database locks for several app instances](01-set-up-database-locks.md) | Replicas share a database and need named locks, and nothing is registered as `Mutex` yet |
| [Lock one record across all instances](02-lock-one-record-across-instances.md) | Concurrent requests on any instance must not run a side effect twice for the same record |
| [Inspect and free locks in the database](03-inspect-and-free-locks.md) | You need to see who holds a lock, free one a crashed process left, or delete idle lock rows |
