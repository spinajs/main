---
"@spinajs/http-lazy-file-uploader": patch
---

`spinajs fs-lazy:process` starts the configured filesystems before it consumes jobs. Before, nothing in the command did, so every job failed with `Filesystem ... not exists` and ended in the dead-letter channel.
