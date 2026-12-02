---
"@spinajs/queue-stomp-transport": patch
---

The broker redaction helpers (`loggableEndpoint`, `loggableReason`, `redactSecrets`) now come from `@spinajs/util`. A configured `login` or `passcode` an error quotes percent-encoded (`p                                        s` for `p@ss`) is now masked too, not only as written.
