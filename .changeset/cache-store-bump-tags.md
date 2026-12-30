---
"@spinajs/cache": minor
"@spinajs/cache-redis": minor
"@spinajs/testing-orm": patch
---

`CacheStore.bump()` takes the tags. The type `TagBump` and the function `stampBumps()` are gone: no store used the stamp they carried.

```ts
// before
public async bump(bumps: readonly TagBump[]): Promise<void> {
  for (const { tag } of bumps) this.forget(tag);
}
// after
public async bump(tags: readonly string[]): Promise<void> {
  for (const tag of tags) this.forget(tag);
}
```

`MemoryCacheStore.bumpNow()`, `NamedCache.applyBumps()` and `CacheService.apply()` take the tags too.
