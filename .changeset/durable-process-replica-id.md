---
"@spinajs/durable": minor
"@spinajs/queue": patch
"@spinajs/scheduler": major
"@spinajs/workflow": major
---

`@spinajs/durable` exports `PROCESS_REPLICA_ID`: host name, process id and a random part, one value for the whole process. The scheduler, the workflow engine and the outbox relay write it as the owner of their leases when they get no `replicaId`. The scheduler now cuts the host name to 40 characters, as the other two did, so a long host name fits its `LeaseOwner` column.

**Breaking:** `defaultReplicaId()` of `@spinajs/scheduler` and `@spinajs/workflow` is removed. Import `PROCESS_REPLICA_ID` from `@spinajs/durable`; it is a string, not a function.
