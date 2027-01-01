---
"@spinajs/http": patch
---

`FileResponse` keeps the original file of every local provider: `fsReadOnly`, `fsTemp`, `fsTenant` and other wrappers over local disk, and an `fsNative` without a `basePath`. Before, the file was deleted after the first answer, so the next request got a 404. Only the temporary copy of a file from a remote provider is deleted. A custom provider of remote files must throw from `resolvePath()` for a relative path, as the shipped ones do: if it returns a path instead, a downloaded copy that lies below that path is kept.

`ZipResponse` writes its archive to the `fs-temp` provider when that is on local disk, so it also works on a read-only provider and leaves nothing among a tenant's files. Otherwise the file's own provider decides where the archive goes, as before. An archive that cannot be removed after the answer no longer ends the process.
