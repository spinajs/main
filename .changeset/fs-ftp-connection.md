---
"@spinajs/fs-ftp": patch
---

Concurrent calls on an FTP provider wait for each other instead of closing the connection, and a closed connection is opened again by the next call. `exists()` and `dirExists()` reject when the server cannot be asked; they answered `false`. `readStream()` downloads the file into `fs-temp` first and streams that copy, so it holds no connection and rejects for a missing file. After `dispose()` every call rejects with `InvalidOperation`.
