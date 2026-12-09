---
"@spinajs/authn-session": patch
---

`MemorySessionStore` no longer shares a session object or a `Data` map with its callers: `save` stores a copy of the session, `touch` stores a copy of the given `Data` map, and `restore` and `listBySubject` answer copies. Before, a change to a restored session (its `Data`, the `authn:tenant` binding in it, its `State`) or to a session after `save` reached the stored row without a `save` or `touch`. A copy keeps the session's class and fields; `Data` values keep their identity.
