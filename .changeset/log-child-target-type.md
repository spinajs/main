---
"@spinajs/log": major
---

`SplitGroupTarget`, `AutoFlushTarget`, `RetryingTarget` and `FallbackGroupTarget` throw `InvalidOption` when an inner target has an unregistered `type`, as a target without a wrapper does. Before, such a target lost entries, or a log call threw a `TypeError`. The start fails when every logger uses the target (rule `*`). A target used only by some loggers fails at their first log line, and at each one after it. Migration: correct the `type` of the inner target, or import the package that registers it.
