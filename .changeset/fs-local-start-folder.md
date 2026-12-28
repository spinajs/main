---
"@spinajs/fs": patch
---

`fsNative` without `basePath` no longer creates the folder of `WORKSPACE_ROOT_PATH` at start, and logs the working directory as its base path: that is where its files go. An application that relied on this folder creates it itself, or sets `basePath`.
