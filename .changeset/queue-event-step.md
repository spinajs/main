---
"@spinajs/queue": major
---

`_ev()` is removed. Migration: `_ev(message)` becomes `() => ev(message)`, and `_ev(message)()` becomes `ev(message)`. Create the message before the function, not in it: `emit()` stores the `MessageId` on the message, so a step that runs again sends the same id and is recognised as a duplicate.
