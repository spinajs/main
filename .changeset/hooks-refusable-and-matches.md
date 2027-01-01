---
"@spinajs/hooks": minor
---

`matches(pattern, action)` is exported: the check the runner uses to find the hooks of an action. A `before` context carries `refusable`, `false` when the action runs whatever the hook does. `RecordingActionHook` records a copy of the input in every phase.
