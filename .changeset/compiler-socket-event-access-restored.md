---
"@spinajs/compiler": patch
---

A socket event's own `@SocketAccess` options (`allowAnonymous`, `resource`, `unfilteredInput`) reach `authz.entryPoints` again. The fix of #1786 was undone when #1725 was merged: the authz section read the written socket controller entries, which drop each event's handler name, so those options were lost.
