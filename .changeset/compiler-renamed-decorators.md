---
"@spinajs/compiler": patch
---

`@Access`, `@AllowAnonymous`, `@Policy`, `@SocketAccess`, `@SocketPolicy`, `@Hidden` and `@Schema` are recognised by the package that declares them, so an import alias (`import { Hidden as Secret }`) works. Before, a column marked by a renamed `@Hidden` was published in the schema and a renamed guard was missing from the manifest. An own `@Access`, `@Policy`, `@SocketAccess` or `@SocketPolicy` no longer counts, also when it wraps the framework's or is `const Access = FrameworkAccess`: the manifest, the OpenAPI document and the doctor show the route without that guard. A re-export still counts. An own `@AllowAnonymous`, `@Hidden` or `@Schema` counts as before. A guard whose import cannot be resolved is missing from the documents too. The checks at run time do not change.
