---
"@spinajs/configuration-fs-protocol": patch
---

`ConfigurationFsPathProtocol.getVar()` is typed `Promise<ConfigVar>` instead of `Promise<any>`, as the documentation shows it.
