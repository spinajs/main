---
"@spinajs/fs-onedrive": patch
---

`writeStream(path, source)` emits `error` and stores nothing when the source closes before its end. Before, the upload waited for the rest of the body forever.
