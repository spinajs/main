---
"@spinajs/fs": minor
"@spinajs/upload": patch
---

New `pipeToClose(streams, target)` in `@spinajs/fs`: pipes a source, and the streams after it, into a stream of `writeStream()` and resolves when the file is stored. `pipeline()` resolves earlier, when a remote upload can still fail. `@spinajs/upload` uses it.
