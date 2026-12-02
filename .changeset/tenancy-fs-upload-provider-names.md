---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: the boot check of the providers the framework uses outside a tenant reads only the provider names of `upload.fs` (`temp` and `files`). `upload.fs.prefix` is a path whose default is `'uploads'`, so with `@spinajs/upload` loaded a tenant provider named `uploads` failed the boot with "upload.fs.prefix names it".
