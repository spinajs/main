# spinajs doctor

`spinajs doctor` reads `app.manifest.json` (written by `spinajs build`) and reports problems that would
otherwise surface as a 500 at runtime or as a silent misconfiguration.

```bash
spinajs build
spinajs doctor                       # text, fails on errors
spinajs doctor --config              # also checks system.dirs and conditional registrations against the loaded configuration
spinajs doctor --format github       # GitHub Actions annotations
spinajs doctor --fail-on warning     # exit 1 on warnings of the app too
spinajs doctor --manifest dist/app.manifest.json
```

## Rules

A linked code has its own page in [Diagnostic codes](diagnostics/README.md), with an example, the fix and the printed line.

| Code | Severity | What it checks |
|---|---|---|
| DOCTOR | error | the manifest cannot be read: missing, not JSON, another `manifestVersion`, or failing its schema. No rule runs; the message names the file and the reason, and says to run `spinajs build` first |
| [DI001](diagnostics/DI001.md) | error | an injected token nothing registers |
| [DI002](diagnostics/DI002.md) | error / warning | a dependency cycle between services (warning when an `optional` or `@LazyInject` edge breaks it) |
| [DI003](diagnostics/DI003.md) | error / warning | an asynchronous service injected into a synchronous one, or `DI.resolve()` of an asynchronous service without `await` |
| [HTTP001](diagnostics/HTTP001.md) | error | two routes with the same method and path, compared as Express does: case-insensitive, parameter names and trailing slashes ignored (`/users/:id` and `/Users/:userId` clash) |
| [HTTP002](diagnostics/HTTP002.md) | error | a route with no `@Access`, `@Policy`, `@AllowAnonymous` or `@Public` on it or on its class |
| [HTTP006](diagnostics/HTTP006.md) | warning | a route marked `@Public` that also has `@Access` or `@Policy` on it or on its class, or a controller marked `@Public` with a class-level one: the guard still runs, so the marker is wrong |
| [HTTP003](diagnostics/HTTP003.md) | warning | a route answering at a path with `//`: a leading slash in the route path (`@Get('/x')` under `users` is `/users//x`) or an outer slash in `@BasePath` is kept as written. `@BasePath('/')` + `@Get('/')` is not reported: it answers at `/` |
| [HTTP004](diagnostics/HTTP004.md) | warning | a route that an earlier parameterised route of the same controller and method shadows: `@Get(':id')` declared before `@Get('slash')` takes `/users/slash`. An earlier GET route also takes a later HEAD route it matches, the same path included, since Express answers HEAD with GET. Only routes of one controller are compared: across controllers the order is the DI registration order, which the manifest does not record |
| [HTTP005](diagnostics/HTTP005.md) | warning | a whole-body `@Body() x: T` or `@AsModel() x: T` where `T` has a property `x`: a body carrying `x` binds `body.x` instead of the whole body |
| [HTTP007](diagnostics/HTTP007.md) | warning | a route that returns the `@spinajs/http` `Page<T>` or `CursorPage<T>` but has no page parameter (`page`, or `cursor` / `after`) among its query arguments: the generated client cannot page through it. The build reports the same code for a page inside a union reply (`Ok<Page<T>> | NotFound`), which it does not mark, and doctor repeats it. See [Paginated replies](../http/10-responses.md#paginated-replies) |
| [CFG001](diagnostics/CFG001.md) | warning | a configuration path read in code whose module has no schema |
| [CFG002](diagnostics/CFG002.md) | error | a `system.dirs.*` entry that does not exist (`--config`) |
| [CFG003](diagnostics/CFG003.md) | info / warning | a registration whose config condition is unmet (`--config`), or one of the app's own packages the compiler could not decide (the app and the packages `spinajs.doctor.ownPackages` lists; a dependency's undecidable registration is its maintainers' to fix) |
| [CFG004](diagnostics/CFG004.md) | error | a name in `http.routes.middlewares` (a string or `{ service }`) that no type registered as `RouteMiddleware` has (`--config`, else the `globalRouteMiddlewares` the build recorded); the message names the closest registered one. The runtime refuses to start with such a name |
| [BLD001](diagnostics/BLD001.md) | error | a dependency fragment older than its build output, or missing |
| [ORM001](diagnostics/ORM001.md) | warning | a model loaded from the database by `@FromModel` (kind `FromDbModel`) that is not an `@AccessResource`. `@AsModel` (`AsDbModel`) builds the model from the request and is not reported. The model is found by its id (`<package>:<ClassName>`): the package the argument's type lives in (only that one when the build recorded it), else the route's own package, else the only model of that name; two same-named models and no way to choose give no finding |
| [SCH003](diagnostics/SCH003.md) | warning | an explicit `@Schema` that differs structurally from the schema derived from its class |
| [SOCK001](diagnostics/SOCK001.md) | error | a socket controller bound to a contract (`@SocketController(prefix, { contract })`) has no `@Command` or `@OnEvent` for a name the contract declares, or the bound contract is not in the manifest |
| [SOCK002](diagnostics/SOCK002.md) | warning | a handler payload that accepts less than the contract lets a client send |
| [SOCK003](diagnostics/SOCK003.md) | warning | a handler result that breaks what the contract promises: a wider type, an enum value or union member the contract does not list, `null` added, or a promised field dropped or made optional (an extra field is not reported) |
| [SOCK004](diagnostics/SOCK004.md) | warning | the contract named in `@SocketController(prefix, { contract })` cannot be resolved: it is not a `defineContract()` variable of this package and no dependency with a manifest fragment exports it, so the controller is left unbound |
| [SOCK005](diagnostics/SOCK005.md) | error | two `defineContract` declarations share one contract id |
| [SOCK006](diagnostics/SOCK006.md) | warning | a `$data` pointer in a contract payload schema names no property, or an optional one: Ajv then skips the rule without an error |
| AUTHZ003 | error / warning | a socket command or event with no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup` on it or on its class: the server denies it (a warning while `http.socket.access.default` is `'allow'`) |
| AUTHZ004 | warning | a queue handler of the app that declares neither `@Job({ access })` nor `@SystemTask(reason)`; `runAs: 'system'` alone does not count |
| AUTHZ005 | warning | a permission an entry point of the app checks that is not in the catalogue (`--config`) |
| AUTHZ007 | warning | the resource extractor of an entry point yields a type its permissions are not checked on, or `fromModel` names a model that is no access resource |
| AUTHZ008 | warning | a route that checks a permission declared with `fields: true` and does not filter its fields with `@Access(…, { fields: 'filter' })` (`--config`); a `fields` the build cannot read counts as filtering and is not reported: the build notes such a route with `CMP001` "the fields option of @Access cannot be read (…): recorded as filtering, AUTHZ008 does not check this route" |
| AUTHZ009 | warning | a schedule, CLI command or `runAs: 'system'` job of the app with no `@SystemTask(reason)` saying why it runs as SYSTEM |
| AUTHZ001 | warning | No entry point reaches a multi-row read of an access resource without `.accessible()`, `.unscoped(reason)` or `runAs(SYSTEM, reason)`, across helpers and injected services |
| AUTHZ002 | warning | No entry point reaches an update or delete builder of an access resource without `.accessible()`, `.unscoped(reason)` or `runAs(SYSTEM, reason)` |
| AUTHZ006 | warning | Every `runAs(SYSTEM, reason)` an entry point reaches gives a literal reason |
| WF001 | error | two `@Workflow` classes declare the same name and version |
| WF002 | warning | a workflow waits for a signal with a `permission`, but no `SignalAuthorizer` other than `DenyAllSignalAuthorizer` is registered: every such signal is rejected |
| WF003 | info | a workflow has more than three registered versions; remove the ones no instance runs on |
| SQL001 | error | an `sql` template that does not parse in the dialect of its connection |
| SQL002 | error | an `sql` template reads a table no model maps |
| SQL003 | error / warning | an `sql` template reads a column no model declares: an error when the table's model is `columns: 'exhaustive'`, a warning on a partial model (the column may exist unmanaged) |
| SQL004 | error | an unqualified column that more than one table of the query has |
| SQL005 | error | the row declared as `sql<R>` differs from the row the query returns (names, types, nullability) |
| SQL006 | error | an INSERT whose VALUES row has more or fewer values than its column list |
| SQL010 | info | a dynamic `sql` statement (it interpolates a fragment or `sql.raw`), which is not checked |
| SQL011 | warning | a connection with `sql` templates has no dialect, or names one no installed driver declares; its templates are checked with the generic mysql grammar and driver-dependent columns are typed `unknown` |
| [TEN002](diagnostics/TEN002.md) | warning | an `sql` template of the app that reads or writes a row-mode tenant table without a predicate on its tenant column: `column = …` or `column IN (…)` as a top-level `AND` term of the `WHERE` or of the table's join `ON`; an `INSERT` that leaves the column out of its column list; a `TRUNCATE` of a tenant table |
| [TEN003](diagnostics/TEN003.md) | warning | a unique index, or a unique column, of a row-mode tenant model the app declares or registers that does not include the tenant column: two tenants could not hold the same value. The primary key is not reported |
| [TEN004](diagnostics/TEN004.md) | warning | a route, schedule or job of the app that declares no tenancy while the app has tenant models (`@TenantRoute()`, `@NoTenant()`, `@AllTenants(reason)`, `@Schedule(name, { tenancy })`, `@Job({ tenancy })`); a route that `TenantMiddleware` in `http.routes.middlewares` covers, mounted without options, is not reported; under a mount with options `[{ tenancy: 'required' }]` delete the options instead of declaring the routes: `required` is the constructor default, so the run time does not change |
| [TEN005](diagnostics/TEN005.md) | warning | an `.acrossTenants(reason)`, `runAcrossTenants(reason, fn)` or `@AllTenants(reason)` of the app whose reason is not a string literal |
| [TEN006](diagnostics/TEN006.md) | error | a schema-mode tenant model on a connection whose dialect is neither `postgresql` nor `pglite`, or (`--config`) on a PGlite connection without `Options.Shared`. Without `--config` a model that is schema-mode only by `tenancy.orm.isolation` is not judged |
| [TEN007](diagnostics/TEN007.md) | error | `.acrossTenants()` on a schema-mode tenant model. Without `--config` a model that is schema-mode only by `tenancy.orm.isolation` is not judged |
| [TEN008](diagnostics/TEN008.md) | warning | code outside `@spinajs/tenancy-orm` that uses the across-tenants mark of a query by hand: the mark key `Symbol.for('@spinajs/tenancy-orm:across')` anywhere (a read of it is reported too), or an assignment to `query.Context.tenancy`; a statement marked so leaves the tenant scope with no reason the manifest shows |
| [TEN009](diagnostics/TEN009.md) | warning | `TenantMiddleware` in `http.routes.middlewares` with options: the build records only that the entry has options, so every route that declares nothing, a dependency's included, has no tenancy in the manifest. Without `--config` reported once per entry the manifest flags `withOptions`; with `--config` once per configuration entry, with the tenancy its options declare. Options `[{ tenancy: 'required' }]` do what the mount does without them (`required` is the constructor default): delete them, and the run time does not change |
| [TEN010](diagnostics/TEN010.md) | warning | an entry point of the app that runs with no tenant scope and reaches a query on a tenant model outside `runInTenant()`, `forEachTenant()`, `runAcrossTenants()` and `.acrossTenants(reason)`, across helpers and injected services: the query throws `TenantRequired`. CLI commands are not reported |
| [TEN011](diagnostics/TEN011.md) | warning | an entry point of the app that runs in one tenant (`required`, `each`) and reaches `.acrossTenants(reason)` or `runAcrossTenants(reason, fn)`. CLI commands are not reported |
| [TEN013](diagnostics/TEN013.md) | error | a schema-mode tenant model (its own `isolation`, or `tenancy.orm.isolation` with `--config`) that is an `@AccessResource`: authz keeps one ancestor table for every tenant and cannot tell the rows of two tenant schemas with the same id apart. Reported in every application, whether or not it loads `@spinajs/tenancy-orm/authz`. Without `--config` a model that is schema-mode only by `tenancy.orm.isolation` is not judged |
| [TEN014](diagnostics/TEN014.md) | warning | a row-mode tenant model with `rls` (its own, or `tenancy.orm.rls` with `--config`) on a connection whose dialect is neither `postgresql` nor `pglite`: `tenant:rls` refuses it, and the flag there only keeps a transaction in the scope of its first statement. A model of another package is judged by the `rls` it states itself, `tenancy.orm.rls` only for the app's own models and those it registers. Without `--config` a model that has `rls` only by `tenancy.orm.rls` is not judged |
| [AUTHZ003](diagnostics/AUTHZ003.md) | error / warning | a socket command or event with no `@SocketAccess`, `@SocketPolicy` or `@SocketPolicyGroup` on it or on its class: the server denies it (a warning while `http.socket.access.default` is `'allow'`) |
| [AUTHZ004](diagnostics/AUTHZ004.md) | warning | a queue handler of the app that declares neither `@Job({ access })` nor `@SystemTask(reason)`; `runAs: 'system'` alone does not count |
| [AUTHZ005](diagnostics/AUTHZ005.md) | warning | a permission an entry point of the app checks that is not in the catalogue (`--config`) |
| [AUTHZ007](diagnostics/AUTHZ007.md) | warning | the resource extractor of an entry point yields a type its permissions are not checked on, or `fromModel` names a model that is no access resource |
| [AUTHZ008](diagnostics/AUTHZ008.md) | warning | a route that checks a permission declared with `fields: true` and does not filter its fields with `@Access(…, { fields: 'filter' })` (`--config`); a `fields` the build cannot read counts as filtering and is not reported: the build notes such a route with `CMP001` "the fields option of @Access cannot be read (…): recorded as filtering, AUTHZ008 does not check this route" |
| [AUTHZ009](diagnostics/AUTHZ009.md) | warning | a schedule, CLI command or `runAs: 'system'` job of the app with no `@SystemTask(reason)` saying why it runs as SYSTEM |
| [AUTHZ001](diagnostics/AUTHZ001.md) | warning | No entry point reaches a multi-row read of an access resource without `.accessible()`, `.unscoped(reason)` or `runAs(SYSTEM, reason)`, across helpers and injected services |
| [AUTHZ002](diagnostics/AUTHZ002.md) | warning | No entry point reaches an update or delete builder of an access resource without `.accessible()`, `.unscoped(reason)` or `runAs(SYSTEM, reason)` |
| [AUTHZ006](diagnostics/AUTHZ006.md) | warning | Every `runAs(SYSTEM, reason)` an entry point reaches gives a literal reason |
| [WF001](diagnostics/WF001.md) | error | two `@Workflow` classes declare the same name and version |
| [WF002](diagnostics/WF002.md) | warning | a workflow waits for a signal with a `permission`, but no `SignalAuthorizer` other than `DenyAllSignalAuthorizer` is registered: every such signal is rejected |
| [WF003](diagnostics/WF003.md) | info | a workflow has more than three registered versions; remove the ones no instance runs on |
| [SQL001](diagnostics/SQL001.md) | error | an `sql` template that does not parse in the dialect of its connection |
| [SQL002](diagnostics/SQL002.md) | error | an `sql` template reads a table no model maps |
| [SQL003](diagnostics/SQL003.md) | error / warning | an `sql` template reads a column no model declares: an error when the table's model is `columns: 'exhaustive'`, a warning on a partial model (the column may exist unmanaged) |
| [SQL004](diagnostics/SQL004.md) | error | an unqualified column that more than one table of the query has |
| [SQL005](diagnostics/SQL005.md) | error | the row declared as `sql<R>` differs from the row the query returns (names, types, nullability) |
| [SQL006](diagnostics/SQL006.md) | error | an INSERT whose VALUES row has more or fewer values than its column list |
| [SQL010](diagnostics/SQL010.md) | info | a dynamic `sql` statement (it interpolates a fragment or `sql.raw`), which is not checked |
| [SQL011](diagnostics/SQL011.md) | warning | a connection with `sql` templates has no dialect, or names one no installed driver declares; its templates are checked with the generic mysql grammar and driver-dependent columns are typed `unknown` |
| TEN002 | warning | an `sql` template of the app that reads or writes a row-mode tenant table without a predicate on its tenant column: `column = …` or `column IN (…)` as a top-level `AND` term of the `WHERE` or of the table's join `ON`; an `INSERT` that leaves the column out of its column list; a `TRUNCATE` of a tenant table |
| TEN003 | warning | a unique index, or a unique column, of a row-mode tenant model the app declares or registers that does not include the tenant column: two tenants could not hold the same value. The primary key is not reported |
| TEN004 | warning | a route, schedule or job of the app that declares no tenancy while the app has tenant models (`@TenantRoute()`, `@NoTenant()`, `@AllTenants(reason)`, `@Schedule(name, { tenancy })`, `@Job({ tenancy })`); a route that `TenantMiddleware` in `http.routes.middlewares` covers, mounted without options, is not reported; under a mount with options `[{ tenancy: 'required' }]` delete the options instead of declaring the routes: `required` is the constructor default, so the run time does not change |
| TEN005 | warning | an `.acrossTenants(reason)`, `runAcrossTenants(reason, fn)` or `@AllTenants(reason)` of the app whose reason is not a string literal |
| TEN006 | error | a schema-mode tenant model on a connection whose dialect is neither `postgresql` nor `pglite`, or (`--config`) on a PGlite connection without `Options.Shared`. A model that is schema-mode only by `tenancy.orm.isolation` is judged by the value of `--config`, else by the one `spinajs build` recorded |
| TEN007 | error | `.acrossTenants()` on a schema-mode tenant model. A model that is schema-mode only by `tenancy.orm.isolation` is judged by the value of `--config`, else by the one `spinajs build` recorded |
| TEN008 | warning | code outside `@spinajs/tenancy-orm` that uses the across-tenants mark of a query by hand: the mark key `Symbol.for('@spinajs/tenancy-orm:across')` anywhere (a read of it is reported too), or an assignment to `query.Context.tenancy`; a statement marked so leaves the tenant scope with no reason the manifest shows |
| TEN009 | warning | `TenantMiddleware` in `http.routes.middlewares` with options: the build records only that the entry has options, so every route that declares nothing, a dependency's included, has no tenancy in the manifest. Without `--config` reported once per entry the manifest flags `withOptions`; with `--config` once per configuration entry, with the tenancy its options declare. Options `[{ tenancy: 'required' }]` do what the mount does without them (`required` is the constructor default): delete them, and the run time does not change |
| TEN010 | warning | an entry point of the app that runs with no tenant scope and reaches a query on a tenant model outside `runInTenant()`, `forEachTenant()`, `runAcrossTenants()` and `.acrossTenants(reason)`, across helpers and injected services: the query throws `TenantRequired`. CLI commands are not reported |
| TEN011 | warning | an entry point of the app that runs in one tenant (`required`, `each`) and reaches `.acrossTenants(reason)` or `runAcrossTenants(reason, fn)`. CLI commands are not reported |
| TEN013 | error | a schema-mode tenant model (its own `isolation`, or `tenancy.orm.isolation` of `--config`, else the one `spinajs build` recorded) that is an `@AccessResource`: authz keeps one ancestor table for every tenant and cannot tell the rows of two tenant schemas with the same id apart. Reported in every application, whether or not it loads `@spinajs/tenancy-orm/authz` |
| TEN014 | warning | a row-mode tenant model with `rls` (its own, or `tenancy.orm.rls` of `--config`, else the one `spinajs build` recorded) on a connection whose dialect is neither `postgresql` nor `pglite`: `tenant:rls` refuses it, and the flag there only keeps a transaction in the scope of its first statement. A model of another package is judged by the `rls` it states itself, `tenancy.orm.rls` only for the app's own models and those it registers |
| CACHE001 | warning | a cache declaration on a route where it cannot work: `CacheControl` on a route that is not GET, HEAD or FILE (it never runs there), `@ResponseCache` on a route that is not GET or HEAD (the application does not start), or on a route that returns nothing (`void`, `undefined`, `null`, `never`, `NoContent`) or a Node stream (`Stream`, `Readable`, `Duplex`, `Transform`, `PassThrough`, `ReadStream`, also as a member of a union). Only the route's own declarations are checked; a controller's applies to the routes it can |
| CACHE004 | warning | `CacheControl` with `public: true` on a route with `@Access` or `@Policy` on it or its class, and no `vary`: the reply depends on who asks and nothing tells a shared cache so. Name the headers (`vary: ['Cookie']`), write `vary: []` when the reply is the same for everyone allowed, or use `private: true`. A `vary` on the route's or the controller's `CacheControl` counts, and a route with `NoStore` on it or its class is not reported |
| CACHE002 | warning | a reply redacted per caller (`@Access(…, { fields: 'filter' })`, or `'filter-rows'`, or a `fields` the build cannot read, on the route or its class) that is cached for more than the caller: `CacheControl` with `public: true` (a route with `NoStore` on it or its class is not reported), or `@ResponseCache` with `scope: 'tenant'` or `'shared'`, which the application refuses when it starts; also when the arguments of either are not literals, because the build then cannot tell (a `@ResponseCache` with such options is refused at start unless its scope is `'principal'`). Keep it `private: true`, or leave `@ResponseCache` at its default scope `'principal'`, written as literals. The rule knows a redacted reply by `AuthzFieldsMiddleware` only; the start-up check of `@ResponseCache` also refuses any other middleware that declares `PerPrincipalReply` |
| CACHE003 | warning | an `sql` template that inserts into, updates or deletes from the table of a model declared cacheable (`@Cacheable`, `registerCacheable` of `@spinajs/cache-orm`): the cache does not see raw SQL, so cached reads stay stale until their TTL. Call `invalidateModel(Model)` after the write and mark the template with `-- spinajs-cache-invalidated` |
| CACHE005 | warning | a `.cache()` call (`@spinajs/cache-orm`) that throws at run time, as far as the build can follow it: in the populate callback of a belongsTo or many-to-many relation or in a join callback (`InvalidOperation`), on a statement filtered by `.accessible()` (`CacheOpaqueStatement`, until authz names its tags), on a statement that reads or joins a model not declared cacheable (`CacheUntrackedTable`), or without `tags` on a statement with a raw SQL fragment or a sub-select (`CacheOpaqueStatement`, unless `cache.orm.onOpaque` is `'skip'`). The build reports it; doctor repeats those of the app and of `spinajs.doctor.ownPackages` |
| CACHE010 | warning | a route with `@ResponseCache` (any scope) whose handler reaches a read filtered per principal by `.accessible()`, followed across helpers and injected services as `AUTHZ001` is: with `@spinajs/cache-http/orm` imported nothing is kept for it; without it the reply outlives a permission change by up to `ttl + swr`. The build reports it; doctor repeats those of the app and of `spinajs.doctor.ownPackages` |

The HTTP rules read the routes a controller inherits from its entry, as the runtime serves them. A report on an inherited route names the base (`AppUploads.create (inherited from @spinajs/upload:UploadController)`) and points at the subclass, the code the app can change. A subclass of a guard-less base, such as `UploadController`, fails HTTP002 unless the subclass has `@Access`, `@Policy`, `@AllowAnonymous` or `@Public`. HTTP001 skips a controller a subclass replaces with an unconditional `DI.register(Sub).as(Base)`, as the runtime mounts only the subclass.

### DI002 details

The rule reports one diagnostic per strongly connected component of the injection graph, and the message
carries a real cycle path found by breadth-first search: `Dependency cycle: A -> B -> A`.

- When a cycle survives with only hard edges (constructor injections and plain property injections), each
  strongly connected component of the hard graph is an error.
- When the cycle exists only because an `optional` or `@LazyInject` property closes it, the component is a
  single warning.

### CFG001 details

A config path is covered when it equals a declared module or starts with `<module>.`. Modules may be dotted
(`authn.oidc`), so the match is by prefix on whole segments, not on the first segment alone. The `system`,
`app`, `configuration` and `process` roots are filled by the configuration itself and are never reported. Each distinct path is reported once.

### CFG004 details

The registered `RouteMiddleware` types are the manifest's services whose `registeredAs` includes `RouteMiddleware`, from the
app and every dependency with a fragment. Like DI001, the rule cannot see a type registered only at runtime
(`DI.register(X).as(RouteMiddleware)` in code) or by a dependency without a manifest fragment: such a name is reported although
the app boots. A class entry (`[MyAudit]` in a JS config) is not checked: the runtime accepts any `RouteMiddleware` subclass
without registration.

### SOCK001-SOCK006 details

A contract id is the literal argument of `defineContract('<id>')`, kept as written across packages, else `<package>:<VARIABLE>`. The rules compare
handlers with the contract by derived schema structure: payloads as requests (the handler must accept what the
contract allows), results as responses (the handler must not return more than promised). A side whose schema is
missing or `x-explicit: 'partial'` is skipped.

A contract imported from another package is resolved through that package's manifest fragment (`package.json#spinajs.manifest`),
by package and export name. When the dependency has no fragment, or its fragment does not list the export, SOCK004 is
reported and the controller is unbound in the manifest. Fix it with an explicit id, `defineContract('<id>')`, or export
the contract from a package that ships a manifest fragment. At runtime `system.manifest.mode: require` refuses to boot
such a controller ("contract of X is not in the manifest").

### AUTHZ001-AUTHZ009 details

The `AUTHZ` rules other than AUTHZ003 report the entry points and findings of the app's own packages: the app, and the
packages `spinajs.doctor.ownPackages` lists. Any other dependency's are its maintainers' to fix. AUTHZ003 covers every
package, since the server denies an unguarded socket entry wherever it is declared.
A `// spinajs-authz-ignore <code>: <reason>` comment on the reported line, or on the line above it, silences that code there
and nothing else; the reason is required. AUTHZ001, AUTHZ002 and AUTHZ006 read the findings the compiler's flow pass writes
to `authz.findings` at build time ([Authz flow findings](authz-flow.md)); an ignored finding stays in the manifest and is
left out of the report. `spinajs doctor --fail-on warning` makes them fail a CI run.

A workspace app lists its own libraries in its `package.json`, so their findings are reported as the app's:

```json
{ "spinajs": { "doctor": { "ownPackages": ["@acme/*", "acme-tools"] } } }
```

An entry is a package name; `*` stands for any run of characters other than `/`, so `@acme/*` takes every package of
the scope. The list must be an array of package names; anything else is ignored. `*` alone or `@*/*` takes every
unscoped or every scoped package, the framework's included. A library is reported only when it ships a manifest fragment (`spinajs build` of the library), since the
findings come from the fragments merged into the app manifest.
The `TEN` rules that report the app's code (TEN002 to TEN005, TEN010, TEN011, TEN014) take the same list.

### SQL001-SQL011 details

`spinajs build` records every `sql` template of `@spinajs/orm` (`sqlQueries` in the manifest). The SQL rules parse
each one with `node-sql-parser` in the dialect of its connection and check it against the models of the app manifest.

The dialect of a connection is set in the app's `package.json`:

```json
{ "spinajs": { "orm": { "dialects": { "default": "postgresql", "reports": "mysql" } } } }
```

Each ORM driver declares its dialect with `@SqlDialect` (`postgresql` for `@spinajs/orm-postgres`, `pglite` for
`@spinajs/orm-pglite`, `mysql`, `sqlite`, `transactsql`), and `spinajs build` records it in the app manifest. A value is such a name or a driver token
(`orm-driver-postgres`). Without one, a connection takes the dialect of its driver with `--config`
(`db.Connections[].Driver`, through `db.Aliases` and `db.DefaultConnection`), else the only dialect installed; otherwise
SQL011 is reported once per connection. The dialect decides the grammar and how raw rows are typed: pg returns `COUNT`,
`bigint` and `numeric` as strings, mysql returns booleans and comparisons as `0`/`1`, sqlite returns dates as text.

Only DML is checked: `SELECT`, `INSERT`, `UPDATE`, `DELETE`, `REPLACE` and `WITH`. A template that is not a whole
statement (`sql\`a = ${x}\`` built to be spliced in), and a DDL, `VALUES`, `MERGE`, `EXPLAIN` or `SHOW` template, is
recorded in the manifest but neither checked nor listed. Put `-- spinajs-sql-ignore` in a template to skip it.

A query passed to `executeSql(…, { connection })` resolves its tables against the models of that connection; when no
model is on it, or the template names no connection, against every model of the app whatever its connection.
Models mapped to one table contribute the union of their columns.

Known limits: identifier case is not modelled (names compare case-insensitively); raw rows are typed from the
column's family and the driver's profile, then from model properties of type `number`, `string`, `boolean`, `bigint`,
`Date` or string literal unions (anything else is `unknown`, since raw SQL bypasses value converters; a `text` column
whose property is a list, as `@Set()` stores one, is the stored `string`; a named alias such as `type Status = 'a' |
'b'` is `unknown`); a profile
describes the driver's default options, so an app that changes them (mysql `decimalNumbers`) declares its own; a
column of a CTE or subquery has no family, so `SUM`/`AVG` over it is `unknown`; when two installed drivers declare
one profile name, the one built last wins; for PostgreSQL and T-SQL the `?` rewrite skips `'…'`, `E'…'`, `$$…$$`,
quoted names and comments (and keeps the jsonb `?|` and `?&` operators) but not a tagged `$tag$…$tag$` string; and
the PostgreSQL grammar does not parse
`DELETE … USING`.

### Tenancy rule details

The tenancy rules read the `tenancy` section of the manifest, which `@spinajs/tenancy`, `@spinajs/tenancy-orm` and `@spinajs/tenancy-http` give an app; an app without it gets none of them. A `// spinajs-tenancy-ignore <code>: <reason>` comment on the reported line, or on the line above it, silences that code there; the reason is required. TEN003, TEN004 and TEN005 report the app's own package; TEN006 and TEN007 every package, since the run time refuses them wherever they are.

A model states its isolation and its tenant column in `@Tenant(options)` or `registerTenantModel(Model, options)`; what it leaves out comes from `tenancy.orm.isolation`, `tenancy.orm.column` and `tenancy.orm.rls`. With `--config` the doctor reads them from that configuration; without it, from the values `spinajs build` recorded in the manifest (`tenancyDefaults`), and where the build recorded none it assumes the defaults: `row`, `tenant_id` and no `rls`.

TEN002 parses each `sql` template of the app in the dialect of its connection, as the SQL rules do, and checks every statement in it, sub-selects, CTE bodies and union members included. A predicate counts when it is a top-level `AND` term; `a.tenant_id = b.tenant_id` between two tenant tables confines both once one of them is confined, and a column of an outer query counts as a value. The `ON` of an outer join keeps the rows of its preserved side: it counts only for the table a `LEFT JOIN` adds, and for no table of a `RIGHT` or `FULL JOIN` (put the predicate into the `WHERE`). An `INSERT` without a column list, a dynamic template and one that does not parse are not checked, and `-- spinajs-sql-ignore` does not silence TEN002: the tenancy ignore comment does.

TEN004 covers the entry points that have a declaration to add: routes, schedules and jobs. A route that declares nothing is not reported when `TenantMiddleware` is in `http.routes.middlewares` of the configuration `spinajs build` ran with, mounted without options. An entry with options declares the tenancy of those routes in its options, which may hold secrets and are not recorded: the manifest marks the entry `withOptions: true` and gives each such route no tenancy. TEN004 and TEN010 then report the app's own routes, with or without `--config`, and TEN009 reports the entry itself, also with or without `--config`, because it is the only finding for the routes a dependency ships: without `--config` it says that the entry has options, with `--config` which tenancy they declare. Options `[{ tenancy: 'required' }]` do what a mount without options does (`required` is the constructor default): delete `options`, and the findings go while the run time stays the same. For any other options, mount it without options and put `@AllTenants(reason)` or `@NoTenant()` on the routes that need them.

TEN006 and TEN007 report what `@spinajs/tenancy-orm` throws at run time for a schema-mode model: its connection's ORM driver must list the schemas the connection reads and build the options of a connection on other schemas, which PostgreSQL does and PGlite does with `Options.Shared` (checked with `--config`); otherwise it throws `NotSupported`: "connection ..., which uses ..., cannot serve schema isolation: <the driver's message> (TEN006)". For TEN007, the rows of the other tenants are in other schemas, so `.acrossTenants()` on a schema-mode model is refused; `forEachTenant()` visits every tenant.

TEN008 reports every package, since a mark written by hand leaves the scope wherever it is. `spinajs build` records such a write as an escape of kind `mark` in `tenancy.escapes`, so the manifest diff lists it next to the declared escapes.

TEN013 and TEN014 are reported for every package. TEN013: authz stores a row's place in the resource tree by type and id, in one table for every tenant, while each tenant schema numbers its rows anew, so the doctor reports such a model wherever the manifest lists it. TEN014: row level security exists on PostgreSQL and PGlite only, so `tenant:rls` refuses a table with `rls` on another connection; set `rls: false` on the model, or keep the warning with an ignore comment when the flag is there for its transaction rule. `tenancy.orm.rls` is the application's switch, so TEN014 judges it for the app's own models and the models it registers; a model of an installed package is reported only when it states `rls: true` itself. A model of another package the app registers is reported at the app's `registerTenantModel()` call, as TEN003 does, so the ignore comment goes above that line. Without `--config` both judge a schema mode or an `rls` that only `tenancy.orm.*` sets by the values `spinajs build` recorded, so a manifest built with another configuration than the one the app runs with may differ; `spinajs doctor --config` reads the configuration itself.

TEN003 reports a model the app declares at its class, and a model of another package the app made a tenant model at the `registerTenantModel()` call; the ignore comment goes above that line. A tenant model a dependency declares or registers itself is its maintainers' to fix and is not reported.

TEN010 and TEN011 read `tenancy.reaches`, which the compiler's flow pass writes at build time, the pass behind AUTHZ001 ([Authz flow findings](authz-flow.md)): it follows each entry point through helpers and injected services of its own package and records each query on a tenant model the package knows that runs in no tenant scope, and each `.acrossTenants()` and `runAcrossTenants()` it reaches. The doctor compares that with the entry point's tenancy in the merged manifest, so a route that `TenantMiddleware` in `http.routes.middlewares` covers is judged as requiring a tenant when it is mounted without options, and as having no tenant scope when it has options. A CLI command is not judged: `--tenant` and `--all-tenants` choose its scope at each run. The pass does not follow code of other packages, and knows a tenant model when the package declares it, extends it or registers it.

#### What the tenancy rules do not see

A tenancy rule that reports nothing has found nothing in what the build could read; it is not a proof that the code is isolated. The rules know a tenant model by `@Tenant()`, by a tenant base class and by a `registerTenantModel(Model, …)` call whose first argument names the class; a model registered through a variable (a loop over classes) is unknown to all of them, and `spinajs build` warns with `TEN016` at such a call. A class written with a cast, parentheses, `satisfies` or `!` around it is read. A `registerTenantModel` passed as a function (`models.forEach(registerTenantModel)`, `.then(registerTenantModel)`) or called through a variable that holds it (`const reg = registerTenantModel; reg(Model)`) is neither read nor warned about: that model is unknown to every rule. TEN009 reads the entry's options only with `--config`; without it, it reports the entry from the flag the build records and cannot say which tenancy the options declare. `tenancy.escapes` of the manifest lists the `.acrossTenants()` and `runAcrossTenants()` calls written as a direct call; one made through an alias variable, `.call()` or an element access is not listed. A class of the app that extends `TenantMiddleware` and is mounted by hand (`@Middleware(MyTenantGuard, …)`) is not read as the route's tenancy: the manifest lists the route as declaring nothing.

TEN003 reads the unique indexes the model declares: `@Index(columns, { unique: true })` with the options written in place, and `@Column({ unique: true })`. A unique index a migration creates, options held in a constant and a decorator imported under another name are not read. TEN004 does not read a declaration made through a function of the app that returns `TenantRoute()`, `NoTenant()` or `AllTenants()`: the route is listed as declaring nothing and reported. TEN006 judges a connection only when the doctor can resolve its dialect (from `package.json#spinajs.orm.dialects`, or from the configured driver with `--config`); another connection is not judged. TEN007 judges an `.acrossTenants()` on a builder whose model the function shows, not one on a builder passed in as a parameter, and it matches the schema-mode model by its class name: a row-mode model that has the class name of a schema-mode model of another package is reported too.

TEN002 reads the `sql` templates of the app only. SQL sent another way (a driver's `execute()` with a string, `sql.raw`, a query builder's raw fragment) is not read; a dynamic template is listed by SQL010 as unchecked and one that does not parse by SQL001. The other side of a tenant predicate is not judged: `tenant_id = u.tenant_id` against a table that is no tenant model, or `tenant_id IN (SELECT id FROM tenants)`, counts as a predicate and confines nothing. A table under row level security (`rls: true`) is reported like any other. The table names of the SQL are compared with the model's `@Model` table name, case-insensitive and without the schema and quotes the SQL may write: a model whose own table name is schema-qualified or quoted (`@Model('billing.invoices')`) never matches, so SQL on it is not judged; name the tenant table in the model without schema or quotes, as the row-mode checks of `@spinajs/tenancy-orm` expect (the connection's schema decides where the table is). A CTE named like a tenant table hides that table in every statement of the template, a later statement included. Correct SQL is reported in three shapes: a predicate outside a derived table (`SELECT * FROM (SELECT * FROM invoices) x WHERE x.tenant_id = ?`: put the predicate inside the derived table), a negated non-equality (`NOT (tenant_id <> ?)`) and a predicate in `HAVING`.

TEN008 finds the mark written in its two plain forms: the expression `Symbol.for('@spinajs/tenancy-orm:across')` with that literal key, and an assignment to the `tenancy` member `@spinajs/tenancy-orm` declares (`query.Context.tenancy = …`). A key built at run time, `Object.assign(query.Context, …)`, `Reflect.set`, an element access (`query.Context['tenancy']`) and a replaced `Context` object are not found.

TEN010 and TEN011 see what the flow pass can follow. It stops at a call whose target the program does not determine (a method of an interface or of a DI token with no class the package shows, a function held in a variable it cannot trace) and at a call into another package; `authz.flow` of the manifest counts both (`opaqueCalls`, `externalCalls`) and the entry points whose handler it could not read (`unresolvedRoots`). It does not record a statement on a builder whose model it cannot name, nor an instance write (`invoice.update()`, `new Invoice().insert()`). So no TEN011 for an entry point does not prove that it reaches no escape: `tenancy.escapes` is the list to review, and it does not depend on the flow pass. A missed TEN010 is caught at run time, where the statement throws `TenantRequired`. Only the app's own package is judged: entry points of a workspace library are not. The pass recognises the tenant scope at the call of `runInTenant()`, `forEachTenant()` or `runAcrossTenants()` itself: a callback the app hands through its own function (`withTenant(t, fn)` that calls `runInTenant(t, fn)`), or passes as `this.method.bind(this)`, is judged in the scope of the caller, so TEN010 reports correct code there; put the ignore comment at the query, or call `runInTenant` directly. An `.acrossTenants()` called by element access (`q['acrossTenants']('x')`) is not read as an escape: the statement counts as a query, TEN011 misses it and `tenancy.escapes` does not list it. The pass stops after 20 rounds over the call graph; functions whose summaries have not settled by then are counted in `opaqueCalls` too. Tenant models are compared by class name: a query on a model of another package that has the class name of one of the app's tenant models is judged as a query on that tenant model.

### CACHE001 and CACHE004 details

Both rules read the `CacheControl` references the build recorded on routes and controllers, with their literal arguments (`@Middleware(CacheControl, 300, { public: true })`). A declaration whose arguments are not literals is not checked by `CACHE004`, and `CacheControl` mounted through `http.routes.middlewares` is not seen at all: the manifest records those entries without options. The route's own declaration wins over its controller's for the scope (`public`), as at run time; `vary` adds up, because both declarations add theirs to the reply. A reply the build records as the bare `Response` (a `FileResponse`, an `SseResponse` returned from a GET route) is not recognised as a file or a stream. The stream check reads the class name of each member of the return type: an app class named `Stream`, `Readable`, `Duplex`, `Transform`, `PassThrough` or `ReadStream` is taken for Node's, and a stream class of a library (`Gzip`, `IncomingMessage`, a web `ReadableStream`, an intersection such as `Readable & SdkStreamMixin`) is not recognised. Both rules become errors in 5.0.

### CACHE003 details

`CACHE003` parses each `sql` template of the manifest in the dialect of its connection, as the SQL rules do, and matches the tables it writes with the models of `cacheModels` on the same connection, ignoring case. Not seen: a dynamic template (one that interpolates a fragment or `sql.raw`), SQL that never passes through the `sql` tag (`executeOnDb` with a string), a template that is not an insert, update, delete or replace statement (`TRUNCATE`, `MERGE`, DDL), a write inside a `WITH` of a select, a template that names the default connection by its alias, and writes that reach a table without naming it (a view, a foreign key with `ON DELETE CASCADE`, a trigger). A target named by the alias of its `FROM` table (MySQL `DELETE i FROM invoices i JOIN ...`, T-SQL `UPDATE i SET ... FROM invoices i ...`) is matched as that table. In an update that joins tables, every table of the statement's table list is reported, also one that is only read. The schema of a qualified name is dropped: `UPDATE archive.invoices` is reported for a model on `invoices`, and a model whose table name carries a schema (`archive.invoices`) is never matched. The templates of installed packages are checked too: a finding in a dependency's file means its table must not belong to a model declared cacheable. The comment `-- spinajs-cache-invalidated` anywhere in the template silences the rule: write it once the code calls `invalidateModel()` after the write.

### CACHE005 details

The build finds `.cache()` by its marker (`@spinajs cache-query`, see [Declaration markers](markers.md)), not by its name, and reads the statement it is part of: the model of the builder, models passed to a join, raw fragments (`RawQuery`, `sql` fragments) and select builders passed as arguments, and `.accessible()` in the chain or on the variable the chain starts from in the same function. It reports one finding per call, the refusal the run would throw first. Not seen, and still thrown at run time: a raw fragment inside a `where(function () { … })` group, a recursive CTE, a populated `@Query` or `@Virtual` relation, `.withAccess()` and `.withFields()`, a statement narrowed by `.within()`, the joined table of a belongsTo populate, the table of a join named by its relation, `.cache()` called on anything but `this` inside a merged callback (`this.where(…).cache(…)`), builders handed between functions, a populate named by a path, a list or a model class, a `.accessible()` assigned in a branch, `whereExist()` by relation name, and a `Lazy` condition. `spinajs build` prints the findings of every installed package and counts them for `--fail-on-warning`; `spinajs doctor` repeats those of the app and of the packages `spinajs.doctor.ownPackages` names.

### CACHE010 details

The build walks the handlers of the routes whose `@ResponseCache` options are literals, the way the authz flow walk does for `AUTHZ001`, and reports the first read of each that `.accessible()` filters, with its path. Not seen: `.withAccess()`, `.withFields()` and `.within()`, which `@spinajs/cache-http/orm` also refuses; a read the walk cannot follow (a builder passed into a callback, or stored and read elsewhere); a builder that is `.accessible()` on only one branch of a choice (`flag ? q.accessible(p) : q`); a route inherited from a dependency's controller, whose handler has no body the build can read; and a `@ResponseCache` whose options are not literals. A builder a helper returns is followed.

## Output formats

`--format` selects one of three renderings; `runDoctor` sorts diagnostics by severity, then file, line and code.

- `text` (default): one aligned line per diagnostic, then a summary line such as
  `2 error(s), 1 warning(s), 1 info`. The location column is blank for diagnostics without a source. A
  finding of an installed package ends with `(from package <name>)`, and the summary counts its warnings apart:
  `0 error(s), 1 warning(s), 0 info, 26 package warning(s)`.
- `json`: a single line, `{"diagnostics":[...],"summary":{"error":0,"warning":0,"info":0,"packageWarning":0}}`.
  A finding of an installed package carries `"fromPackage": true`; `warning` counts the app's warnings only.
- `github`: workflow annotations, `::error file=<file>,line=<line>,col=<col>,title=<code>::<message>`.
  `warning` stays `::warning`, `info` becomes `::notice`; without a source the `file=` part is omitted. A finding
  of an installed package has no `file=` part either, since its path is relative to the package: the message ends
  with `(from package <name> <file>:<line>)`.
  Special characters are escaped as GitHub requires (`%`, CR and LF in messages; also `:` and `,` in `file` and `title`).

## Exit code

`0` when nothing reaches the `--fail-on` severity (`error` by default), otherwise `1`. The command never
exits the process itself; the CLI entry does.

Under `--fail-on warning` only the warnings of the app count: those with no source, or whose source is the app or a
package `spinajs.doctor.ownPackages` lists ([AUTHZ001-AUTHZ009 details](#authz001-authz009-details)). A warning
whose source is another installed package, such as `CFG003` for a conditional registration inside a
framework package, is printed and marked but does not fail the run: only its maintainers can fix it. An error
fails the run wherever its source is, since an unregistered token or a route clash stops the app whichever package
declares it.

There is no flag for the strict gate, in which every package's warning counts. To get it, list every package as the
app's own: `{ "spinajs": { "doctor": { "ownPackages": ["*", "*/*"] } } }`. A `*` never crosses a `/`, so the scoped
packages need the second pattern. `spinajs build --fail-on-warning` reads the same list.

## Writing a rule

A rule is `{ code, describe, run(manifest, ctx) }` and must be pure: fs, env and config come through
`DoctorContext`. Add it to `DEFAULT_RULES` in `packages/compiler/src/doctor/rules/index.ts` and a fixture
test under `packages/compiler/test/doctor/`.
