---
"@spinajs/scheduler-http": patch
---

From the 3.x merge-up (#954): Breaking: run-now with `wait` waits at most `scheduler.http.runWaitTimeout` (30 s), then answers 202 with the unfinished run.
