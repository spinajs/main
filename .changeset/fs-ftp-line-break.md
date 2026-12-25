---
"@spinajs/fs-ftp": patch
---

A path with a line break is refused with `InvalidArgument` before anything is sent. It used to close the FTP connection of the provider until the process restarted.
