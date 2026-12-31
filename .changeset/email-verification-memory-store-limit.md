---
"@spinajs/email-verification": major
---

`MemoryEmailVerificationStore`, the default store, no longer grows without a limit. It removed an expired verdict only when the same domain was checked again, so a process that checked many different domains kept all of them until it stopped. It now holds 100,000 verdicts at most and drops the least recently used one; a dropped domain is checked again.

Breaking for a subclass that reads the protected `Verdicts`: it was a `Map` of `{ verdict, expiresAt }` and is now an `LruTtlCache<string, CachedVerdict>` of `@spinajs/util`:

```ts
// before
this.Verdicts.get('dns:example.com')?.verdict;
// after
this.Verdicts.get('dns:example.com');
```
