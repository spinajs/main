---
"@spinajs/scheduler": patch
---

From the 3.x merge-up (#954): `runNow({ wait: true })` without a started loop throws SchedulerNotRunning instead of hanging.
