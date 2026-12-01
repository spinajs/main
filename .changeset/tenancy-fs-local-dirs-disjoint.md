---
'@spinajs/tenancy': patch
---

`@spinajs/tenancy/fs`: two holders of tenants' files (the backend of a tenant provider, a dedicated provider) whose local directories are the same, or of which one lies inside the other, fail the boot with `InvalidOption`, also with no `provider` link between them. The directories are read from the `basePath` of the local provider at the bottom of each holder's chain in `fs.providers` (the working directory when it has none, as `fsNative` uses) and compared by directory identity, so a link, a short name or a UNC spelling does not get around it. The dedicated providers of one tenant are not compared with each other; a holder whose files are not on a local provider is not compared.
