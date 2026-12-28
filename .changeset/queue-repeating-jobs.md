---
"@spinajs/queue": patch
---

A job with `ScheduleCron`, `SchedulePeriod` or `ScheduleRepeat` runs on every repeat. With `queue.deduplicate` on (the default) only the first repeat ran, because all of them carry one `JobId`. Before you upgrade, delete schedules on the broker that you no longer need: their repeats were skipped until now and run again after the upgrade.
