---
"@spinajs/scheduler": minor
---

From the 3.x merge-up: a repeated failure warns once per cause (#928); step results are returned (#932); `runNow` with `wait` refuses with `SchedulerNotRunning` instead of hanging when nothing can run it (#954); `markHandled(name)` moves a schedule past the occurrences the application ran itself (#962).
