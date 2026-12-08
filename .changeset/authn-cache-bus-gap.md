---
"@spinajs/authn-cache": patch
---

`TagBusCredentialChangeBus` listens to `TagBus.onGap`: when the tag bus may have lost deliveries (a pub/sub bus after a reconnect), both credential caches of the process drop every entry once.
