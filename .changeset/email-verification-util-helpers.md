---
"@spinajs/email-verification": major
"@spinajs/codemods": patch
---

`@spinajs/email-verification` uses the cache, time limit and shared-run helpers of `@spinajs/util` instead of its own copies.

Breaking: `LruCache` and `withTimeout` are no longer exported. Import them from `@spinajs/util`:

```ts
// before
import { LruCache, withTimeout } from '@spinajs/email-verification';
const cache = new LruCache<string>(100);
cache.set('key', 'value', 5000);
// after
import { LruTtlCache, withTimeout } from '@spinajs/util';
const cache = new LruTtlCache<string, string>({ maxEntries: 100 });
cache.set('key', 'value', { ttlMs: 5000 });
```

The protected field `Lru` of `EmailVerification` is an `LruTtlCache` too. The error text of a verifier or store that takes too long changes from `timed out after 3000 ms` to `Operation timed out after 3000ms`, in the log and in the output of `email-verification:check`. The `removed-names` transform of `spinajs upgrade --to 4` marks both imports.
