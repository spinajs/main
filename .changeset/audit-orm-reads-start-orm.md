---
"@spinajs/audit-orm": patch
---

Reading a trail of `TableAuditStore` or `OutboxAuditStore` starts the `Orm` when nothing has started it, and so does `pruneAudit()`. Before, such a read in a command failed with `no ORM connection`, and `spinajs compliance:evidence` wrote a bundle without any event of the trail and exited with 0. Collect bundles that the command wrote before this change again when their `README.md` lists the trail as unreadable or not verified. The command now fails while a migration is pending.

`sinceEach()` and `aboutEach()` throw `AuditConfigError` when no connection has the table of the trail. `compliance:evidence` lists such a trail as unreadable, for example the built-in `history` in an application without `@spinajs/orm-history`, and still writes the bundle. A sealed trail or an archive without its table fails the command.

The check that two trails do not share a table runs again once the `Orm` has started. Before, an answer from an earlier call could miss two trails that name one archive connection by different names, and `pruneAudit()` then deleted the events of both at the shorter retention.
