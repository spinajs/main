---
"@spinajs/fs": patch
---

The `fs` schema now fills the defaults of `fs.middlewareTimeoutMs` (30000), `fs.hasher.defaultAlgorithm` (`sha256`), `fs.fileInfo.timeout` (30000) and `fs.fileInfo.args` (`['-n']`); the code no longer falls back on its own.
