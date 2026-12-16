---
"@spinajs/cache-orm": patch
---

The fault suite also checks a shared tier that loses tag versions or is started again, a replica that writes before it ever read, a process that only writes, the shared tier holding the writer's bump when the write returns, the writer's own cache behind a late shared tier, and a crash between an autocommit write and its log row; each property runs against a deliberately broken implementation too. No runtime change.
