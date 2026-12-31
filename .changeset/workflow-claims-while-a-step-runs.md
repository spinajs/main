---
"@spinajs/workflow": minor
---

`WorkflowWorker` goes on claiming due instances while a long step runs. One replica now runs up to `workflow.concurrency` instances at any time; before, it claimed nothing until every instance of its last claim had parked or ended, so new instances, due timers and signals waited for the slowest step.

`WorkflowEngine.claimDue()` is new: it claims into the free slots and answers one promise per activation it started. `tick()` still claims once and waits for those activations, as a test needs it.

What to do: check that the application copes with `workflow.concurrency` (default 10) instances running side by side in one process, or lower it. On SQLite it stays 1.
