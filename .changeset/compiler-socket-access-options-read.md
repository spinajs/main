---
"@spinajs/compiler": patch
---

The manifest records `allowAnonymous` and `resource` of `@SocketAccess` given through a constant, a spread or a quoted key; an `allowAnonymous` the build cannot read is recorded as letting unauthenticated callers in, with a CMP001 note.
