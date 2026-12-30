---
"@spinajs/cache-orm": minor
"@spinajs/cache-http": patch
---

The services `RecentBumps` and `WriteTagPublisher` replace the exported instance `recentBumps` and the functions `publishWriteTags()` and `publishTags()`:

```ts
// before
await publishWriteTags(driver, tags);
// after
@Autoinject(WriteTagPublisher) protected Publisher: WriteTagPublisher;
await this.Publisher.publish(driver, tags);
```

`RecentBumps` subscribes to the bus by itself, so a bus that extends `TransactionalTagBus` no longer records what it delivers: remove its call of `recentBumps.record()`. `CacheableModels.ofWrite(query)` replaces `writtenEntry(query)`, and `writeTags()` takes that entry as its first argument.

An Orm in a container with its own singletons (`child({ isolateSingletons: true })`) now uses the cache service of that container, for its cached selects and for the tags of its writes. Before, it shared the one of the root. `cache().invalidate()` of the root no longer reaches its entries: call `invalidate()` on the cache service of the container.
