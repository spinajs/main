# Declaration markers

A framework package tells the compiler what one of its declarations is with a JSDoc block tag on that declaration:

    /** Rows of one model. @spinajs query select */
    export interface ISelectQueryBuilder<T> { … }

A marker counts only when `spinajs.compilerPlugins` in the `package.json` of the analysed package matches the package that declares it (default `["@spinajs/*"]`). A marker of any other package is ignored, and one `PLG010` info per file names it. A package that marks its own code lists itself: `"compilerPlugins": ["@spinajs/*", "my-app"]`.

The compiler resolves the symbol a piece of application code uses (through imports and re-exports) and reads the tag. A type inherits a marker from its base classes and from the interfaces a class or interface extends; an interface a class only implements passes nothing on. A user declaration with the same name carries no tag and plays no role, and renaming or moving the declaration keeps its role.

A value is one word. Text after it is comment text. A marker reaches other packages through the `.d.ts`, so the package must build with `removeComments` off (the repository default). A package that writes markers has a `tsdoc.json` that extends the repository's root one, because typed lint reads `tsdoc.json` from the package folder.

| Role | Value | On | Read by |
|---|---|---|---|
| `query` | `select`, `update`, `delete`, `insert` | an ORM query builder class or interface; subclasses inherit it | the authz flow pass (`builderOf`), which follows `select`, `update` and `delete`. Any other value than these four fails the compile, with the file and line of the declaration that carries it. |
| `copy` | none | a builder method that returns a copy of the builder (`clone()`) | the flow tracer: calls after it change the copy. A member that overrides a marked one is a copy as well |
| `authz-scope` | `accessible`, `unscoped` | a builder method that scopes the query it is called on | the query tracers. A member that overrides a marked one scopes nothing |
| `run-as` | none | a method `(principal, reason, fn)` that runs `fn` as `principal` | `isSystemRunAs` |
| `system-principal` | none | the principal constant that means "the system" | `isSystemRunAs` |
| `tenant-scope` | `all` | a builder method that runs its one statement across tenants (`.acrossTenants(reason)` of `@spinajs/tenancy-orm`) | the flow pass (`tenantScopeOf`): the statement is in the `all` scope, and the call leaves the tenant scope (TEN011) |
| `tenant-run` | `tenant`, `all` | a function that runs the callback it is handed in one tenant (`runInTenant`, `forEachTenant`) or across tenants (`runAcrossTenants`) | the flow pass (`tenantRunOf`): what the callback reaches runs in that scope; `all` leaves the tenant scope (TEN011) |
| `cache-query` | none | `.cache()` of `@spinajs/cache-orm` on the select builders | the build step `engine:cache-queries` (`CACHE005`): each call it can follow is checked for the refusals that throw at run time |

Whether a builder call runs the query is not marked; the type of its result decides. The result is taken apart first: `null` and `undefined` are dropped, a union or intersection gives its members, and a type parameter gives its constraint. The call runs the query when any part is `any` or `unknown`, when a part is no `select`, `update` or `delete` builder and is awaitable or async-iterable (`first()`, `then()`, `stream()`, `paginate()`), or when nothing is left, as for an unconstrained type parameter.

Add a role only together with the compiler code that reads it, and list it here.

## Related

- [Allow a plugin](06-compiler-plugins.md#allow-a-plugin): the `spinajs.compilerPlugins` list that decides whose markers count.
- [Source helpers](../compiler-api/02-source-helpers.md#markers): read markers in a plugin of your own.
- [Authz flow findings](authz-flow.md): the pass that reads most of these roles.
