---
"@spinajs/authz-orm": patch
---

With `authz.orm.rls.session: true`, `AuthzRlsSessionSettings` sends its settings only on a connection whose driver reports `supportedFeatures().sessionSettings`. Before, every statement on another connection of the app, such as a SQLite or MySQL one, failed with `NotSupported`.
