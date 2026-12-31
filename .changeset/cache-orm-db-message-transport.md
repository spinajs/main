---
"@spinajs/cache-orm": minor
---

`DbMessageTransport` carries the messages of `@spinajs/message-bus` through the table `cache_tag_log`, so an application with a database needs no other transport. It reads the table beside `DbTagBus`. The bus uses it once the package is imported.
