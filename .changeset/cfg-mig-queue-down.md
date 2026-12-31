---
"@spinajs/queue": patch
---

Queue migrations that had an empty `down()` now undo their `up()`; `Queue_2026_07_02_00_00_00` cannot be undone and its `down()` now rejects instead of doing nothing.
