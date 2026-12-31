---
"@spinajs/authz-cache": minor
---

`@spinajs/authz-cache`: `MessageBusCacheTags` renders an access plan's tags as decision tags of the domain, its ancestors and `*`, so a value cached under them is dropped by every change `MessageBusChangeBus` publishes that could change the plan. It renders nothing unless the domain and every ancestor of it booted with `MessageBusChangeBus`.
