---
"@spinajs/fs-ftp": major
---

`stat()` of a missing file throws `IOFail`, as the other file systems do. It returned `null`, against its type.

**Migration:** replace `(await ftp.stat(path)) === null` with `!(await ftp.exists(path))` for a file and `!(await ftp.dirExists(path))` for a directory, or catch `IOFail`.
