# workflow recipes

Task-first guides to `@spinajs/workflow`: long-running processes that survive restarts, waits for people and deadlines, undoing finished steps, durable fan-outs, exactly-once writes and events, repairing instances and shipping new versions, and testing with a fake clock.

| Recipe | Use it when |
| --- | --- |
| [Run a multi-step process that survives restarts](01-run-a-process-that-survives-restarts.md) | A business process spans several calls, hours or days, and must go on after a crash or a deploy |
| [Wait for an approval, with reminders and a deadline](02-wait-for-an-approval.md) | A process stops until a person or another system answers, and must not wait forever |
| [Undo finished steps when a later step fails](03-undo-finished-steps.md) | Steps change other systems, and a failure later on must roll those changes back |
| [Process many items in parallel, durably](04-process-items-in-parallel.md) | One instance handles a list of items, several at a time, and must resume each item where it stopped |
| [Write to the database and publish an event exactly once](05-write-and-publish-exactly-once.md) | A step saves rows and announces them, and a crash must neither repeat nor lose either |
| [Repair failed instances and ship a changed workflow](06-repair-and-ship-a-new-version.md) | An instance failed on a bug, or the workflow code must change while instances are running |
| [Test a workflow with a fake clock](07-test-with-a-fake-clock.md) | A test must prove what a workflow does after days of sleeping, a signal or a timeout |
