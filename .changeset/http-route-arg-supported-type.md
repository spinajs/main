---
"@spinajs/http": major
"@spinajs/authn-http": major
"@spinajs/authn-oidc": major
"@spinajs/authz-http": major
"@spinajs/authz-http-admin": major
"@spinajs/intl-http": major
"@spinajs/orm-http": major
"@spinajs/users-http": major
---

Breaking: `RouteArgs` and `IRouteArgs` have no `SupportedType` any more. Nothing read it: a route argument is found by the name given to `Parameter()`, which is the class name of its handler.

Migration: delete the `SupportedType` getter from your own route argument classes. A getter left in place compiles and does nothing, unless it is marked `override`.
