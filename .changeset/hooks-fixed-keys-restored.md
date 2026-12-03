---
"@spinajs/hooks": patch
---

A `before` hook can no longer hide a key the action does not declare mutable from the hooks after it. The runner puts each such key back to the caller's value before the next hook; when the hook's object refused that (a frozen or sealed object, a getter or non-writable property, a `Proxy` that does not write what it reports), the writes were ignored and the next hook (a guard) decided on the hook's value while the action ran on the caller's. The next hook now gets a new plain object: the caller's input with the mutable keys the hook changed.
