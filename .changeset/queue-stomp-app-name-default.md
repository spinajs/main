---
"@spinajs/queue-stomp-transport": patch
---

The default client id takes the default of `app.name` (`spinajs`) from the schema of `@spinajs/configuration` instead of its own `no-app`. An app without `app.name` that consumes a topic durably sets `clientId` to the old id, `no-app-<APP_ENV>-<name>`, before the upgrade; otherwise its waiting messages stay in the old subscription.
