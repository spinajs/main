---
"@spinajs/fs": major
---

The underscore copies of the helper functions are removed: `_read`, `_write`, `_append`, `_copy`, `_move`, `_rename`, `_rm`, `_mkdir`, `_list`, `_stat`, `_dirExists`, `_isDir`, `_download`, `_upload`, `_hash`, `_fileHash`, `_fileInfo`, `_zip`, `_unzip`, `_fs`, `_exists`, `_isOfType`, `_isOfMimetype` and `_readFile`. Migration:

- Most have the same arguments without the underscore: `_read(path, encoding, name)` becomes `read(path, encoding, name)`.
- Five returned a function. `_fs(name)()` becomes `getFs(name)`, and `_exists(path, name)()`, `_isOfType(path, extension)()`, `_isOfMimetype(path, mimetype)()` and `_readFile(path, options)()` become `exists(path, name)`, `isOfType(path, extension)`, `isOfMimetype(path, mimetype)` and `readFile(path, options)`. Where the function itself was passed on, write `() => exists(path, name)`.
- Some plain names are also names of `node:fs/promises`: import with an alias where one module needs both.
