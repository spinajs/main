---
"@spinajs/fs-onedrive": patch
---

`@azure/identity` goes from 3 to 4 and `@microsoft/microsoft-graph-client` to 3.1; the unused `@azure/msal-node` is no longer a dependency. The provider behaves as before. An empty `tenantId`, `clientId` or `clientSecret` still stops the boot, now with a `CredentialUnavailableError` that names the missing one. A TypeScript subclass that assigns `OneDriveCredentials` needs version 4 of `@azure/identity` too, and has to compile as an ES module.
