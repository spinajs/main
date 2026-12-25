---
"@spinajs/reflection": patch
---

A scan of `ListFromFiles()` and `ResolveFromFiles()`, which finds controllers, CLI commands, schedules, workflows and socket handlers, now works in a folder whose path holds glob syntax, such as `app[x]`, `app{a,b}` or `app+(a)`. It found nothing there, without a message.
