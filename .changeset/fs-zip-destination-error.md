---
"@spinajs/fs": patch
---

`zip()` rejects with an `IOFail` when its destination fails. Before, a failed upload was an uncaught error and the call never settled, and a failed local destination (full disk, missing folder) was reported as a success. A partial archive on a local destination is removed, also when a source fails.
