---
"@spinajs/queue-stomp-transport": patch
---

A STOMP message whose body is JSON but not an object goes to the dead-letter channel, like a body that is not JSON. A body of `null` threw inside the client and was never acknowledged, which stopped the subscription; `5`, `"text"` and `[]` reached the handler.
