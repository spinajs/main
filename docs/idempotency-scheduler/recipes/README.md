# idempotency-scheduler recipes

Task-first guides to `@spinajs/idempotency-scheduler`: deleting expired idempotency keys on a schedule, and sweeping them on demand. For the scheduler itself, see the [scheduler recipes](../../scheduler/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Delete expired idempotency keys on a schedule](01-sweep-on-a-schedule.md) | The app stores idempotency keys in the database and runs `@spinajs/scheduler` |
| [Sweep expired keys now and read what was deleted](02-sweep-now.md) | A script, an admin action or a test of the configuration must clear expired keys before the next occurrence |
