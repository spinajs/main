---
"@spinajs/cache-orm": minor
"@spinajs/cache-http": patch
"@spinajs/testing-orm": patch
---

The service `SelectCachePlanner` replaces the functions `planStatement()` and `describeReads()`:

```ts
// before
const plan = planStatement(query);
// after
@Autoinject(SelectCachePlanner) protected Planner: SelectCachePlanner;
const plan = this.Planner.plan(query);
```

The query middleware `CachedSelectGuard` replaces `PortCheck` and `portCheck`. It looks at a select when it runs, so a statement with `.cache()` that never runs no longer counts `cache.error` with `op: 'port'`.

A select with `.cache()` that is issued while its transaction commits is now treated like one inside the transaction: it is refused when it may not be cached, and `cache.skip` is counted. Before, it ran uncached without either.

`@spinajs/cache-http/orm` has to be imported before the Orm boots, as its docs say. A later import no longer replaces the result cache of a running Orm but hides it, which turns the caching of selects off: every `.cache()` and every lookup by key runs uncached and counts `cache.error` with `op: 'port'`, and one warning names the class.
