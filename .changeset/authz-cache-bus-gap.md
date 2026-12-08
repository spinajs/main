---
"@spinajs/authz-cache": patch
---

`TagBusChangeBus` listens to `TagBus.onGap`: when the tag bus may have lost deliveries (a pub/sub bus after a reconnect), every authz domain of the process drops its cached decisions and reloads its models once. The re-sync is a `local` change, like the one after a deaf start: it is not put on the tag bus.
