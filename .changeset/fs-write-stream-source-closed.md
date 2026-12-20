---
"@spinajs/fs": patch
---

`writeStream(path, source)` emits `error` (`ERR_STREAM_PREMATURE_CLOSE`) when the source closes before its end. Before, the write stream stayed open forever.
