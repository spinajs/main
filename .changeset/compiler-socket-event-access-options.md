---
"@spinajs/compiler": patch
---

A socket event's own `@SocketAccess` options (`allowAnonymous`, `resource`, `unfilteredInput`) are recorded in the manifest's `authz.entryPoints[].access`, as a command's are; they were dropped, so the manifest showed such an event closed to anonymous callers while the server let them reach the check. Rebuild the manifest: its hash moves for an app with such an event.
