---
"@spinajs/cache-orm": minor
---

`DbMessageTransport` carries the messages of `@spinajs/message-bus` through the table `cache_tag_log`, so an application with a database needs no other transport. It is not used until you register it:

```ts
DI.register(DbMessageTransport).as(MessageTransport);
```

It reads the table beside `DbTagBus`, and each hears the rows of the other: a listener of the message bus also gets the tags of ORM writes.
