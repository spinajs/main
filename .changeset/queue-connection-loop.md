---
"@spinajs/queue": minor
---

New `ConnectionLoop` for transport authors: it holds whether one broker connection is up, lets callers wait for it with `whenReady(timeoutMs?)`, and runs one redial at a time after a drop. How to dial, and how long to wait between two attempts, stays with the transport.
