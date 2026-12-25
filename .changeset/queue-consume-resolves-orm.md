---
"@spinajs/queue": patch
---

`QueueService.consume()` of a job class resolves the `Orm` before it subscribes. Before, a worker that never resolved the `Orm` failed every job on its `queue_jobs` row, before `execute()` ran, and the job ended in the dead-letter channel. A database that cannot be reached or a pending migration now rejects `consume()`. Consuming events needs no database, as before.
