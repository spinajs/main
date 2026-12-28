---
"@spinajs/queue": patch
---

With `queue.deduplicateEvents` on, an event with `ScheduleCron`, `SchedulePeriod` or `ScheduleRepeat` is handled on every repeat. Only the first repeat within `queue.deduplicateTtl` was handled, because all of them carry one `MessageId`.
