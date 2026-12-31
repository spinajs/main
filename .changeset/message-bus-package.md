---
"@spinajs/message-bus": minor
"@spinajs/util": minor
---

New package `@spinajs/message-bus`: one bus that tells every process of an application that something changed. `publish(tags)` calls the listeners of this process at once and sends the tags to the other processes; `subscribe(listener, onGap)` hears them, and `onGap` says when messages may be missing. A `MessageTransport` carries the messages; `messageBus.transport` names it. A service registered under `BusMember` is started before the first message this process publishes, so a process that only publishes also reaches, for example, a shared cache. The package has only the transport that stays in the process. `@spinajs/message-bus/testing` runs several processes in one test. No other package uses the bus yet.

`ListenerSet` of `@spinajs/util` has a new method `emitAndWait(value)`, which resolves once every listener settled.
