---
"@spinajs/compiler": patch
---

`@Access`, `@AllowAnonymous`, `@Policy`, `@SocketAccess`, `@SocketPolicy`, `@Hidden` and `@Schema` are recognised by the package that declares them, so an import alias (`import { Hidden as Secret }`) works. Before, a column marked by a renamed `@Hidden` was published in the schema and a renamed guard was missing from the manifest. A guard or `@Schema` of your own with one of these names no longer counts, also when it wraps the framework's or is `const Access = FrameworkAccess`: the manifest, the OpenAPI document and the doctor show the route without that guard, and the schema derived from the class is published instead of the one passed to your `@Schema`. A re-export still counts. An own `@Hidden` still leaves the column out. The checks at run time do not change.
