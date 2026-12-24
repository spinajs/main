---
"@spinajs/queue": patch
---

A job with `ScheduleCron`, `SchedulePeriod` or `ScheduleRepeat` runs on every repeat. With `queue.deduplicate` on (the default) only the first repeat ran, because all of them carry one `JobId`.
