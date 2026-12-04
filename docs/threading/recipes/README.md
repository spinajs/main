# threading recipes

Task-first guides to `@spinajs/threading`: locking a job across instances, queuing work inside one process, throttling and retrying API calls, and testing code that takes a lock.

| Recipe | Use it when |
| --- | --- |
| [Run a job on one instance only](01-run-a-job-on-one-instance.md) | A scheduled job or import runs on several replicas but must happen once, and stop when it loses the lock |
| [Serialize work inside one process](02-serialize-work-in-one-process.md) | Concurrent requests change the same record, or should share one refresh |
| [Throttle and retry calls to an external API](03-throttle-and-retry-calls.md) | An API limits how often you call it, or answers `429` and `5xx` |
| [Test code that takes a lock](04-test-code-that-takes-a-lock.md) | A unit test covers code that calls `mutex_acquire()` and must run without a database |
