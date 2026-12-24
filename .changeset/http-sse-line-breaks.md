---
"@spinajs/http": patch
---

`SseStream.send()` starts a new `data:` line at a bare carriage return too, and `comment()` writes one comment line per line of text, so such text can no longer add fields or events to the stream.
