---
"@spinajs/hooks": patch
---

A `before` hook can no longer hide a key the action does not declare mutable from the hooks after it. The runner put each such key back to the caller's value before the next hook, but a frozen or sealed object, a getter or non-writable property, or a `Proxy` could ignore or misreport those writes, and an accessor could answer the runner truthfully and the next hook (a guard) with another value, while the action ran on the caller's value. The next hook now always gets a new plain object: the caller's input with the mutable keys the hook changed.
