---
"@spinajs/compiler": patch
---

`@Access`, `@AllowAnonymous`, `@Policy`, `@SocketAccess`, `@SocketPolicy`, `@Hidden` and `@Schema` are recognised by the package that declares them, so an import alias (`import { Hidden as Secret }`) works. Before, a column marked by a renamed `@Hidden` was published in the schema and a renamed guard was missing from the manifest. A decorator of your own with one of these names, also one that only wraps the framework's, no longer counts as a guard in the manifest, the OpenAPI document and the doctor. The check at run time does not change.
