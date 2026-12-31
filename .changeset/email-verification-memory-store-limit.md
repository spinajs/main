---
"@spinajs/email-verification": major
---

`MemoryEmailVerificationStore` kept the expiry time of each verdict by hand, which `LruTtlCache` of `@spinajs/util` already does; the store now uses it. As a side effect the number of verdicts has a limit, 100,000, where expired ones used to stay until the same domain was checked again.

Breaking for a subclass that reads the protected `Verdicts`: it was a `Map` of `{ verdict, expiresAt }` and is now an `LruTtlCache<string, CachedVerdict>` of `@spinajs/util`:

```ts
// before
this.Verdicts.get('dns:example.com')?.verdict;
// after
this.Verdicts.get('dns:example.com');
```
