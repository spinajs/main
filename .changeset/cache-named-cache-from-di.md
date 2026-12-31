---
"@spinajs/cache": minor
---

`NamedCache` is made by the container, so an application can replace it: `container.register(MyCache).as(NamedCache)`. The running computations of a cache moved into a class of their own; `wrap()` behaves as before.

**Breaking** for code written against an earlier build of `@spinajs/cache`: a `NamedCache` made with `new` has no container and no configuration, and `CacheHost` no longer has `Container`, the ttl jitter and the check of a name.

```ts
// before
new NamedCache('reports', host);
// after
container.resolve(NamedCache, ['reports', host]);
```
