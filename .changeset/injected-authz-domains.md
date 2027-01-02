---
"@spinajs/configuration-http": patch
"@spinajs/configuration-db-source": patch
"@spinajs/electron": patch
---

`ConfigurationController`, `DbConfigSourceBotstrapper` and `ElectronIpcBridge` take the authz service from the injected `AuthzDomains`, so they ask the `AuthzDomains` an application registered.
