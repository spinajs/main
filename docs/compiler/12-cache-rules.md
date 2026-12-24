# Cache rules

The `CACHE` rules find cache declarations that do nothing, leak a reply or throw. This page says what each rule reads and what it misses; the page of each code has the example and the fix.

| Code | Finds |
| --- | --- |
| [CACHE001](diagnostics/CACHE001.md) | A cache declaration that has nothing to cache |
| [CACHE002](diagnostics/CACHE002.md) | A reply redacted per caller, kept for more callers |
| [CACHE003](diagnostics/CACHE003.md) | Raw SQL that writes a cached table |
| [CACHE004](diagnostics/CACHE004.md) | A public reply of a guarded route without `vary` |
| [CACHE005](diagnostics/CACHE005.md) | A `.cache()` call that throws |
| [CACHE010](diagnostics/CACHE010.md) | A cached reply that holds a read filtered per principal |

No finding is not a proof that caching is safe. The limits below say what each rule does not see.

## CACHE001 and CACHE004

Both read the `CacheControl` the build recorded on the route and its controller, with its literal arguments: `@Middleware(CacheControl, 300, { public: true })`.

- `CACHE004` skips a declaration whose arguments are not literals.
- `CacheControl` in `http.routes.middlewares` is not seen: the manifest records those entries without options.
- The route's own declaration wins over its controller's for `public`. `vary` adds up, because both add theirs to the reply.
- A file or stream returned as the bare `Response` type (`FileResponse`, `SseResponse`) is not recognised.
- The stream check goes by class name. An app class named `Stream`, `Readable`, `Duplex`, `Transform`, `PassThrough` or `ReadStream` is taken for Node's. A library's stream (`Gzip`, `IncomingMessage`, a web `ReadableStream`, `Readable & SdkStreamMixin`) is not recognised.

## CACHE003

The rule parses each `sql` template in the dialect of its connection, as the [SQL rules](10-sql-rules.md) do. It compares the tables the template writes with the cacheable models of the same connection, without case.

Not seen:

- a dynamic template, and SQL that never passes through the `sql` tag;
- a statement that is not an insert, update, delete or replace (`TRUNCATE`, `MERGE`, DDL), and a write inside the `WITH` of a select;
- a template that names the default connection by its alias;
- a write that reaches the table without naming it: a view, a trigger, a foreign key with `ON DELETE CASCADE`;
- a model whose table name carries a schema (`archive.invoices`).

Reported too often:

- an update that joins tables: every table of the list is reported, also one it only reads;
- `UPDATE archive.invoices`: the schema is dropped, so it counts for a model on `invoices`.

An alias in the target is followed (MySQL `DELETE i FROM invoices i JOIN …`, T-SQL `UPDATE i SET … FROM invoices i`). Templates of installed packages are checked too: such a finding means that the package's table must not belong to a cacheable model.

## CACHE005

The build finds `.cache()` by its [marker](markers.md), not by its name. It reads the model of the builder, the models passed to a join, raw fragments and select builders passed as arguments, and `.accessible()` in the chain or on the variable the chain starts from. It reports one finding per call.

Not reported, and still thrown at run time:

- a raw fragment in a `where(function () { … })` group, a recursive CTE, a populated `@Query` or `@Virtual` relation;
- `.withAccess()`, `.withFields()`, and a statement narrowed by `.within()`;
- the joined table of a `belongsTo` populate, and the table of a join named by its relation;
- `.cache()` in a merged callback on anything but `this` (`this.where(…).cache(…)`);
- a populate named by a path, a list or a model class;
- a builder handed from one function to another, and an `.accessible()` assigned in a branch;
- `whereExist()` by relation name, and a `Lazy` condition.

## CACHE010

The build walks the actions of the routes whose `@ResponseCache` options are literals, as it does for [AUTHZ001](diagnostics/AUTHZ001.md), and reports the first read that `.accessible()` filters. A builder that a helper returns is followed.

Not seen:

- `.withAccess()`, `.withFields()` and `.within()`, which `@spinajs/cache-http/orm` refuses to cache as well;
- a read the walk cannot follow: a builder passed into a callback, or stored and read elsewhere;
- a builder that is `.accessible()` on one branch only (`flag ? q.accessible(p) : q`);
- a route inherited from a dependency's controller, because the build has no body to read;
- a `@ResponseCache` whose options are not literals.

## Related

- [`@spinajs/cache-http`](../cache-http/README.md) and [`@spinajs/cache-orm`](../cache-orm/README.md)
- [`CacheControl`](../http/33-built-in-route-middlewares.md#cachecontrol-and-nostore)
- [spinajs doctor](doctor.md)
