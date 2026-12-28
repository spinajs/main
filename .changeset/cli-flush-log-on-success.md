---
"@spinajs/cli": patch
---

The `spinajs` bin flushes the log targets after a successful command too, for at most 2 seconds. Until now it did so only after a failed one, and the last lines a target still buffered were lost: a `FileTarget` keeps up to 100 lines for up to 1 second, so a short command could leave nothing in the file.
