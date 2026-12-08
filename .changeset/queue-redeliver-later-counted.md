---
'@spinajs/queue': major
---

Only the queue's own `RedeliverLater` (new `queueRedelivery()`, told apart by the new `isQueueRedelivery()`) is a forced, uncounted redelivery; a `RedeliverLater` thrown by a handler is a retry with its `delayMs`, counted against `maxRetries` whatever `onEventFailure` says, and dead-lettered as `exhausted` once they are used up. `RedeliverLater.source` (`'handler' | 'queue'`) is new. `CONFORMANCE_LATER_EVENT` is new in `@spinajs/queue/testing`. The conformance case `redelivers an event whose handler asked for a later delivery, whatever onEventFailure says` is renamed `redelivers an event the queue asked to deliver later, whatever onEventFailure says` and throws the queue's own `RedeliverLater`; a new case counts a handler's `RedeliverLater` against `maxRetries`.
