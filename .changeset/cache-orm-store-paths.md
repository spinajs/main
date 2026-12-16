---
"@spinajs/cache-orm": patch
---

The cache suites check the lifetime and the tag versions of an entry on every way it reaches the store: a lookup and its fill, `cache().wrap()`, and the refresh of a stale entry, which `.cache({ swr })` also takes; each against a deliberately broken implementation too. No runtime change.
