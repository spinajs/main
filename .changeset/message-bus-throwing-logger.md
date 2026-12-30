---
"@spinajs/message-bus": patch
---

A logger that cannot write, for example because a log target cannot be built, no longer stops the message bus. When a listener fails, the listeners after it still hear the message, `publish()` does not reject for it, and a failing `async` listener does not end the process.
