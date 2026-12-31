---
"@spinajs/durable": minor
"@spinajs/queue": patch
"@spinajs/workflow": patch
---

`Clock` has a new method `settleWithin(work, ms)`: it waits until the promise `work` settles, but at most `ms`, and never rejects. `Heartbeat.stop()`, the outbox relay and the workflow engine and worker wait with it when they stop; how long they wait has not changed. A clock of your own that extends `Clock` gets the method from it. Nothing to do.
