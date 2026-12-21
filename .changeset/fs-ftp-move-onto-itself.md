---
"@spinajs/fs-ftp": patch
---

`copy()` and `move()` reject with an `IOFail` when the destination is the source file: the same path with the provider itself or another provider for the same server and account as `dstFs`, or a file with the same size and date through another account or a wrapper. Before, such a `move()` deleted the only copy.
