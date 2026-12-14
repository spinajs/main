# session-provider-db recipes

Task-sized walkthroughs of `@spinajs/session-provider-db`: moving sessions into a SQL table with its migrations and indexes, and running the expired-session sweep where you want it.

| Recipe | Use it when |
| --- | --- |
| [Keep sessions in your SQL database](01-keep-sessions-in-a-sql-database.md) | Sessions must survive restarts and be shared by several instances that already share a SQL database |
| [Sweep expired sessions from one scheduled job](02-sweep-expired-sessions-from-a-scheduled-job.md) | Every replica sweeps the same table, or deletes should run at a quiet hour with a run history |
