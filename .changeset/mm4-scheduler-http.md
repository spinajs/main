---
"@spinajs/scheduler-http": minor
---

From the 3.x merge-up: run details carry the step results (#932); run-now with `wait` waits at most `scheduler.http.runWaitTimeout` ms (30 s) and answers 202 with the unfinished run when the time runs out (#954).
