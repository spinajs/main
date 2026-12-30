# Release notes — telemetry, http, teams: a secret that cannot be loaded stops the boot

## Breaking changes

- `@spinajs/telemetry`, `@spinajs/http`, `@spinajs/teams`: `telemetry.auth.token`, `http.cookie.secret` and
  `teams.invitations.secret` refuse a value that cannot be loaded. When the value is still a reference such as
  `aws-secrets://prod/cookie-secret`, the boot stops with an `InvalidConfiguration` that names the key. This happens
  when no imported package registers the protocol, and also when the secret store does not answer: **a store that cannot
  be reached now stops the start of an application that takes one of these keys from it**, `spinajs` commands and CI
  jobs included. Import the package that registers the protocol in a config file, so that the `spinajs` commands see it
  too. To start without `telemetry.auth.token`, add `?optional=true` to the AWS reference; the other two keys need a
  value, so give an environment without the store its own. A secret that itself begins like `name://` is refused too:
  generate another one. When `http.cookie.secret` changes, cookies signed with an earlier secret do not verify any more
  and users sign in again; when `teams.invitations.secret` changes, send open invitations again.

# Release notes — telemetry-otel: traces go to the endpoint of the standard variables

## Fix

- `@spinajs/telemetry-otel`: an application with `otel.enabled: true` that names its collector in
  `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT` or `OTEL_EXPORTER_OTLP_ENDPOINT` and does not set `otel.endpoint` sends its
  traces there. Before, they went to the default, `https://otel.highlight.io:4318/v1/traces`. Without an endpoint
  variable the default stays, and `OtelTracing` logs a warning that names it. A headers variable
  (`OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_TRACES_HEADERS`) does not name an endpoint: when only that one is
  set, the traces and these headers go to the default, so set the endpoint of your collector too. To keep the default
  next to an endpoint variable, or to stop the warning, set `otel.endpoint` to it. The exporter speaks OTLP over HTTP
  with JSON: when the variable names a gRPC port (usually 4317), set `otel.endpoint` to the HTTP endpoint.
  `config.get('otel.endpoint')` is `undefined` when the application does not set the key; set it when you build your own
  exporter from it. In a subclass of `OtelTracing`, `this.endpoint` is `undefined` when only a variable names the
  endpoint.

# Release notes — http: file downloads keep the original, __Host- cookies without a domain, client address over a Unix socket

## Fix

- `@spinajs/http`: `FileResponse` keeps the file it sends for every local file provider. Before, a file served through
  `fsTemp` over a local provider, or through an `fsNative` without a `basePath`, was deleted after the first download.
  Only the temporary copy of a file from a remote provider (FTP, OneDrive, S3) is deleted. An application has nothing to
  do. A custom provider of remote files must throw from `resolvePath()` for a relative path, as the shipped ones do; if
  it returns a path, a downloaded copy below that path is kept.
- `@spinajs/http`: when `ZipResponse` or `JsonFileResponse` cannot remove its temporary file after the answer, the
  failure is ignored. Before, it became an unhandled rejection.
- `@spinajs/http`: a response cookie whose name starts with `__Host-` is sent without the `domain` of
  `http.cookie.options`, because browsers refuse such a cookie with one. Before, an application that set a `domain`
  there could not keep a user signed in where the session cookie has that prefix (`authn.session.cookie.hostPrefix`, by
  default on outside development and test). All other cookies keep the configured `domain`. An application has nothing
  to do.
- `@spinajs/http`: a hop count in `http.trustProxy` covers a proxy that connects over a Unix socket or a named pipe
  (`http.port` set to a path). The connection counts as the first proxy, so `req.storage.realIp` is the client address
  from `X-Forwarded-For`, and `requestOrigin()` reads `X-Forwarded-Proto` and `X-Forwarded-Host`. An application that
  listens on a socket path behind a proxy sets `http.trustProxy: 1`, or the number of its proxies; a list of addresses
  does not cover a socket path. An application on a TCP port has nothing to do.

# Release notes — intl-orm, orm: changing the language of an entity keeps its default-language text

## New

- `@spinajs/orm`: `ModelBase.snapshotColumn(name, value)` records a value as the diff baseline of one column and keeps
  the unsaved edits of the others. It does not set the property.

## Fix

- `@spinajs/intl-orm`: a translation loaded by a query, by the language of a request or by `translate()` no longer
  counts as an edit. Before, an entity loaded in one language and saved in another stored the loaded texts as the
  default-language text or as the translation of the new language. `update()` of a translated entity without an edit now
  writes nothing and returns `RowsAffected: 0` instead of `1`.
- `@spinajs/intl-orm`: `setLanguage()` and `translate()` show the default-language text of each translated column again
  before another language applies. Code that calls `setLanguage()` on a loaded entity and then reads a translated
  property gets that text, not the one of the previous language. An unsaved edit stays, and `update()` saves it in the
  new language. A subclass of `IntlModelMiddleware` that assigns translations itself must call `setLanguage()` first and
  `snapshotColumn()` for each text. Two kinds of entity do not know their default-language text: the joined target of a
  populated belongs-to relation, and one that was never loaded (`new Product({ Id: 1 })`). Load them with a query of
  their own before you change their language.
- `@spinajs/orm`: `insert()`, the static `insert()` and `archive()` clear the snapshot before they take the new one.
  Only an override of `takeSnapshot()` that calls `changeSet()` sees a difference: it gets every column.

# Release notes — queue-amqp-transport: unsubscribe() does not lose messages

## Fix

- `@spinajs/queue-amqp-transport`: a message that arrives while `unsubscribe()` of a message class, or
  `QueueService.stopConsuming()`, stops the consumer goes back to the queue, where another consumer or the next
  `subscribe()` gets it. Before, it was acknowledged without a handler and lost, up to `prefetch` messages for a busy
  queue. A consumer that is still starting, on `subscribe()` or after a reconnect, is cancelled as soon as it has
  started. An application has nothing to do. For a message class routed to several channels, await `subscribe()` before
  `unsubscribe()`: otherwise the channels whose start has not begun stay subscribed. A subclass of `AmqpQueueClient` can
  override the new protected `requeueMessage(channel, msg)`.

# Release notes — fs: getInfoFromStream() settles when exiftool stops reading early

## Fix

- `@spinajs/fs`: `FileInfoService.getInfoFromStream()` settles also when exiftool stops reading before the stream ends.
  It returns the metadata when exiftool ended normally, and rejects with `IOFail` when exiftool failed or ran into
  `fs.fileInfo.timeout`. An application has nothing to do.

# Release notes — configuration: a broken config file fails the boot, refused values are named

## Breaking changes

- `@spinajs/configuration`: a config file that failed to import or parse was logged and skipped, so the application
  started without it (default ports, no controllers, shared defaults instead of the environment file). The
  configuration resolve now rejects with `InvalidConfiguration` naming the file, and the original error is its
  `cause`. Fix or remove a broken config file. There is no option to skip it.

## New

- `@spinajs/configuration`: code that has to know the environment before `Configuration` resolves had to copy the
  `--env` / `APP_ENV` / `NODE_ENV` / `development` order. `chooseEnvironment()` now returns the environment the
  configuration would load and where it came from (`'--env'`, `'APP_ENV'`, `'NODE_ENV'` or `'default'`).

## Fix

- `@spinajs/configuration`: a module schema with `propertyNames` no longer fails the boot on `<module>.__file__`. The
  JS and JSON file sources stopped adding the debug-only `__file__` array to every top-level object they load, so a
  loaded module holds only the keys of its files. Code that read `__file__` gets `undefined`; the loaded file is still
  logged at trace level.
- `@spinajs/configuration`, `@spinajs/internal-logger`: a refused configuration boot now prints its violations. Each
  violation was logged through `InternalLogger`, which held it until `Configuration` resolved, and a refused boot
  never resolves it. The line only appeared in the exit dump, which `process.exit()` skips. The boot now calls the new
  `InternalLogger.flush()` before it rejects, so the buffered startup lines and one line per violation go to the
  console before the app's `catch` runs. `@spinajs/internal-logger` gains `InternalLogger.flush()` and the protected
  `dumpBuffer()` hook; a subclass that saved leftovers from its own `beforeExit` listener should override
  `dumpBuffer()` instead.
- `@spinajs/configuration`: a config value that coerces to a non-finite number is refused. A string such as
  `'Infinity'`, `'-Infinity'` or `'1e999'` (often an environment variable) under a schema `number` or `integer` used
  to pass and skip `minimum` / `maximum`. Now every non-finite number in a validated module is a violation at its path
  (`must be a finite number`): the boot fails with `InvalidConfiguration`, and `set()` / `merge()` refuse the change.
  This also refuses a literal `Infinity` or `NaN` a JS config file sets under a key its schema does not type.
  `findNonFinite()` is now exported by `@spinajs/configuration`.
- `@spinajs/configuration`: an unknown service in a list read by `@AutoinjectNamedServices` or `resolveNamedServices`
  now names the registered services in its `ServiceNotFound` message, `(registered: "A", "B")` or `(registered:
  none)`, as `@AutoinjectNamedService` already did. Before, the message named only the missing service.
- `@spinajs/configuration`: the new `FrameworkConfiguration.violationsAdded(path, value, over?)` reports what a change
  would break without applying it.

## Documentation

- `@spinajs/configuration` (docs): a schema default inside a nested object is not filled while that object is missing
  from the config, so `get()` returns `undefined`. The schema validation guide now says to give each such nested
  object `default: {}` on every level. It also explains that a `required` key inside such an object becomes mandatory,
  and that `default` at the schema root fails the boot.

# Release notes — configuration-db-source: the Default and Watch columns belong to the database, the watch poll survives a bad row

## Breaking changes

- `@spinajs/configuration-db-source`: `Default` and `Watch` of an exposed option changed in the database used to be
  reset from code at every start. The start-up sync now writes them only when it inserts the row, so an
  administrator's change lasts. A `defaultValue` or `watch` flag changed in code in a later release no longer reaches
  existing rows; update them in a migration.
- `@spinajs/configuration-db-source`: the watch poll ignored the `Watch` column and polled only the options the code
  declared with `watch: true`, so switching watching off or on for a row had no effect. The poll now reads the exposed
  rows whose `Watch` column is set, and the watch timer runs as soon as the configuration table is ready. A watched
  row whose value cannot be read as its type is skipped and logged once instead of failing the poll.
  `exposeOptions.watch` only seeds the column when the row is inserted; set the column in a migration where it should
  differ.

## New

- `@spinajs/configuration-db-source`: reacting to a watched option changed in the database needed a subclass of the
  bootstrapper that diffed values after every poll. The watch poll now emits `configuration.db.changed` `(slug,
  previous, next)` on the root DI container for each value it changed. A listener that throws is logged and does not
  stop the poll.
- `@spinajs/configuration-db-source`: the watch timer could not be stopped by the application, outlived the ORM during
  container dispose, and a sweep after a failed one started a second timer. The timer now runs in the new
  `DbConfigWatcher` service, which `Container.dispose()` ends before the ORM. `await
  DI.resolve(DbConfigWatcher).dispose()` stops the watch by hand. Calling `bootstrap()` on the db-source bootstrapper
  starts it again, at once when the ORM is already resolved. An application that resolves the ORM before its
  bootstrappers run now gets its exposed options written and the watch started from `bootstrap()`; before, both were
  silently skipped. A watcher runs at most one timer, and a replacing timer waits for the poll in flight.

## Fix

- `@spinajs/configuration-db-source`: one watched row whose value a configuration schema refuses no longer stops the
  watch poll. Before, the valid changes to other watched options in the same poll were never applied and the error
  repeated on every tick. Now the refused option keeps its previous value, the rest of the poll applies, the refusal
  is logged once, and the row is not tried again until its value changes.
- `@spinajs/configuration-db-source`: a value in the `configuration` table that the configuration schemas refuse no
  longer stops the application from starting. Before, the next start failed with `InvalidConfiguration`, and the
  message did not say the value came from the database. Now the row is skipped, the start uses the file value or the
  schema default, and `configuration row <Slug> refused: <violation>` is logged. Rows are checked in `Id` order. Of
  two rows that are only valid together, the first one can be skipped.
- `@spinajs/configuration-db-source`: in an app that guards the configuration table, queries made before
  `AuthzService` resolved each added a `di.resolved.AuthzService` listener and a timer. Ten or more exposed options
  printed `Possible EventEmitter memory leak detected` to stderr at start. A wait ended by the 15-second fallback also
  left its listener behind. All waiting queries now share one wait, and the sweep of exposed options waits for authz
  once before its first insert, so the warning is gone and an app no longer needs to hold the sweep back.
- `@spinajs/configuration-db-source`: after `migrateTestDatabase()` or an app's own `OrmMigrator.migrate()`, the
  exposed options were never written to the `configuration` table and no watch timer ran, unless the `Orm` was
  resolved again. The bootstrapper now sweeps on `orm.migrated` too. The new `whenSwept()` lets a test await the
  sweep.
- `@spinajs/configuration-db-source`: a guarded process without an http server whose own boot of the root
  `AuthzService` is refused (for example before `migrate-up` created the authz tables) no longer logs the 15 s warning
  and an error on every poll. The warning is logged once and the refusal once per cause; each poll still retries, so
  values arrive again once the boot succeeds.

## Documentation

- `@spinajs/configuration-db-source` (docs): the docs resolved `DbConfigSourceBotstrapper` to trigger a poll, which
  after replacing it with a subclass returns a separate instance that is not bound. They now resolve the subclass, and
  the recipes register it `.as(DbConfigSourceBotstrapper)` so code that resolves the base class reaches the bound
  instance.

# Release notes — configuration-http: values are stored as validated, one error body, a permission for Default and Watch

## New

- `@spinajs/configuration-http`: `PATCH /configuration/:slug` now needs the new permission `configuration:manage` on
  the entry to change `Default` or `Watch`. Before, `configuration:update` alone was enough. Without the new
  permission, a body with either field answers 403 and nothing is written. Bodies with only `Value` work as before.
  `admin.configuration` (and so `admin`) grants the new permission. A custom role that should keep changing `Default`
  or `Watch` needs `'configuration:manage'` added to its grants.

## Fix

- `@spinajs/configuration-http`: `PATCH /configuration/:slug` validated a type-converted copy of `Value` and `Default`
  and then stored the value as sent. On a number entry, `"0x15"`, `"1e1"`, `true` or `null` answered 200 and left a
  row that the database configuration source could not read. Values are now validated without type conversion,
  whatever `validation.coerceTypes` is set to: a JSON number for `number`, `float` and `range`, a JSON boolean for
  `boolean`, a string for the string types, and inside `json` values the types the slug schema asks for. Any other
  value answers 400, for example `Value must be integer`. Clients that sent numeric or boolean strings (including
  values copied from a `GET`, which returns the stored string form) must send the typed JSON value.
- `@spinajs/validation`: `DataValidator.tryValidate(schema, data, { coerceTypes: false })` validates one call without
  type coercion, as for a strict schema id.
- `@spinajs/configuration-http`: `PATCH /configuration/:slug` answered a body without `Value` (or with a `Watch` that
  is no boolean) with the framework's `{ parameter, details, message: 'validation error' }`, but a refused value with
  `{ error: { message } }`, and with the default `validation.messages: false` that message only said `Value is
  invalid`. Both now answer `{ code, message }` (`configuration.invalid_body` or `configuration.invalid_value`), and
  the message names the broken constraint whatever `validation.messages` says: `Value is required`, `Watch must be
  boolean`, `Value must be <= 25`, `Value must be equal to one of the allowed values`. Clients of this route branch on
  `code` and read `message`, instead of `details`, `message: 'validation error'` or `error.message`. The
  `validation.messages` default of the framework is unchanged.

# Release notes — http: client errors are no longer 500s, one error hook, listen address, static entries that can be switched off

## New

- `@spinajs/http`: `ErrorObserver` is one hook that sees every error the server answers. That covers errors thrown in
  a route (a policy, an argument, an action, including those an `@OnError` handler or `ErrorHandlerService` answered)
  and errors raised before routing (a body parser, a server middleware, an unmatched path). Before, logging every 5xx
  took an `ErrorHandlerService` for route errors plus a server middleware error handler for the rest, because a route
  answers its own errors and a server middleware never sees them. Register a subclass with
  `@Injectable(ErrorObserver)`. It is called once the answer is complete. It receives the error, the request, the
  status the server answered with, whether the answer reached the client and, for route errors, the route, controller
  and stage. It cannot change the answer.
- `@spinajs/http`: new `http.host` selects the address the server listens on (`127.0.0.1` for loopback only, or a LAN
  address). Not set, the server listens on every interface, as before. The configuration schema now checks
  `http.port`: an integer from 0 to 65535, digits as text (converted, as from an environment variable), or a named
  pipe or Unix socket path holding `/` or `\`. A pipe or socket path still works as before, and cannot be combined
  with `http.host`. Other text in `http.port`, such as `eighty`, used to make Node listen on a pipe or socket of that
  name; it is now refused at the configuration check. So are number forms other than plain digits (`'1e3'`,
  `'0x1F90'`, `'+8080'`, `'8080.0'`). The type `IHttpServerConfiguration.port` is now `number | string`: narrow it
  before arithmetic or building a URL.
- `@spinajs/http`: an `http.Static` entry can be switched off with `Enabled: false`. The value must be `true`, `false`
  or absent; any other value stops the start, so `'false'` from an environment variable cannot open a folder. It is
  read once at start, so a `ConfigVar` there follows the merged configuration. Before, an entry added by any config
  file could not be removed or turned off by another.
- `@spinajs/http`: `@MountWhen((container, config) => boolean | Promise<boolean>)` mounts a controller only when the
  condition returns `true`. An unmounted controller is not created, has no routes and is not in the OpenAPI spec.

## Fix

- `@spinajs/http`: in production (`configuration.isProduction: true`), a 500 answered by `ServerError` (an unmapped
  error, or one mapped to `ServerError`) no longer carries the exception's message or its properties. The body is `{
  message: 'Internal server error' }`. The error, with its stack, is still logged at `error`. Outside production, and
  for errors mapped to other statuses, bodies are unchanged.
- `@spinajs/http`: a path with malformed percent-encoding (`/files/%ZZ`) answered 500 and logged an ERROR line for
  every request. It now answers `400 { message: 'request path is not valid percent-encoding' }`.
- `@spinajs/http`: body-parser refusals that answered 500 now answer 413 (body over the parser's `limit`) or 415
  (unsupported charset or encoding), or 400 for any other client error.
- `@spinajs/http`: all of these refusals are now framework exceptions (`BadRequest`, `EntityTooLargeException`,
  `UnsupportedMediaTypeException`), so an app that remaps them in the error map controls these answers too.
- `@spinajs/http`: a client that accepts only `text/plain` now gets JSON bodies labelled `application/json`. The body
  itself is unchanged.
- `@spinajs/http`: the error handler logs by status. 401 and 404 answers are logged at `debug`, other 4xx at `warn`,
  everything else at `error`, and each entry has a `status` field. A coded exception with a 5xx status is now logged
  at `error` (it was `warn`). Monitoring that counted `warn` entries for 401 or 404 must watch `debug` entries.
  `Response` has a new getter `statusCode`.
- `@spinajs/http`: a server middleware that does not set `Order` now sorts as `0` (after CORS, before the request-id
  and timing middlewares). Before, its `Order` was `undefined`, the sort compared `NaN` and its position in the
  pipeline was undefined.
- `@spinajs/http`: two controllers declared in one file no longer share one controller cache entry. The second one
  used to get the first one's route parameter names (its arguments bound to the wrong names) and its JSDoc in the
  OpenAPI document. Cache keys now end with a hash of the class name (`<version>_<hash>_<class name hash>`); old
  entries are cleaned up as before.
- `@spinajs/http`: a request accepting HTML no longer hangs when a response template is missing, for example when the
  package was built without the root `copy-static` step. When neither the page's template nor `serverError.pug` can be
  rendered, it answers 500 with `http.FatalTemplate` and a ticket (plain text for a non-HTML client), and logs one
  error line with that ticket. Before, the request was never answered and the process logged an unhandled rejection.
- `@spinajs/http`: `HTTP_STATUS_CODE` has every standard 2xx, 3xx, 4xx and 5xx code, among them 207, 402, 410, 412,
  422 (`UNPROCESSABLE_CONTENT`), 428, 502 and 504. `new Json(body, { StatusCode: 422 })` used to fail to compile and
  needed a cast; it now compiles and answers 422. No existing member changes.

# Release notes — http-swagger: public routes are declared public, non-JSON responses, disabled means no docs, schema fixes

## New

- `@spinajs/http-swagger`: a route can declare a non-JSON response with the repeatable JSDoc tag `@produces
  <media-type>` (`@produces text/csv`, `@produces text/plain; version=0.0.4`). It applies to the 2xx responses. JSON
  and XML types keep the documented schema, other text is a string, and anything else is binary; `204` and `205` get
  no content. On a `FileResponse` route it names the real type instead of `application/octet-stream`. An invalid value
  fails the document build. Routes without the tag are documented as before.
- `@spinajs/http`: the controller cache parses `@produces` into `IMethodDoc.produces`.

## Fix

- `@spinajs/http-swagger`: the swagger routes (`/docs/`, `/docs/swagger.json`) no longer count as unguarded routes.
  Before, `authz.http.unguardedRoutes: 'throw'` stopped the server because of them, and `'warn'` warned about them at
  every start. `SwaggerController` now carries its own marker that `@spinajs/authz-http` reads as a class-level
  `@AllowAnonymous`; http-swagger still does not import authz-http. The routes stay public. Turn them off with
  `http.swagger.enabled: false`.
- `@spinajs/http-swagger`: `@Schema` DTOs document correctly in three cases that came out wrong:
  - an ajv `$data` value (`minimum: { $data: '1/from' }`) is no longer copied into the OpenAPI document, where it is
    invalid;
  - a `$ref` to another schema's `$id` (`items: { $ref: 'app.LogEntry' }`) now points to that schema's component
    instead of becoming `{}`;
  - `default` is kept in component schemas, as query parameters already kept it.
- `@spinajs/http-swagger`: `http.swagger.enabled: false` now means no docs at all. `SwaggerController` is not mounted,
  and `/docs/ui` and `/docs/static` serve no files, so every `/docs` path answers the app's normal 404. Before, the
  routes stayed mounted (answering their own 404) and both static folders kept serving files. The static folders
  follow the configuration key, not an override of `SwaggerService.IsEnabled`.
- `@spinajs/http-swagger`: a missing `swagger-ui-dist` now gives one warning at start that says what it disables (the
  Swagger UI page cannot load its files from `/docs/ui`) and how to fix it (install `swagger-ui-dist`, or point the
  `http.swagger.ui.*Url` keys at the CDN). It replaces http's generic "static file path … not exists" line. There is
  no warning when the docs are disabled or the UI already loads from a CDN.

## Documentation

- `@spinajs/http-swagger` (docs): the named-schemas page now says that `oneOf`, `anyOf` and `allOf` are walked for
  named types, as `items` and `properties` are; only `additionalProperties` is not. The downloads table lists
  `SseResponse` (`text/event-stream`, string schema).

# Release notes — authz-http, authz-rbac: a failed authz boot is visible, @AllowAnonymous on a route, stores that refuse to boot without tables

## Fix

- `@spinajs/authz-http`: a root authz domain that fails to boot, or an unguarded route under
  `authz.http.unguardedRoutes: 'throw'`, still stops the HTTP server, and now also sets `process.exitCode = 1` and
  emits `authz.boot.failed` on the root container with the error. Before, the process kept running without HTTP and
  looked healthy. Add `DI.on('authz.boot.failed', () => process.exit(1))` to end it.
- `@spinajs/authz-http`: `@AllowAnonymous()` on a route now opens it under a class-level `@Policy(IsAuthenticated)`.
  The route answered 401 before, even though the decorator was there, and public routes such as `/health` had to live
  in a controller of their own. Only `IsAuthenticated` is lifted: the other policies of its group, an
  `IsAuthenticated` on the route itself and a class-level `@AllowAnonymous()` behave as before. Other class groups are
  alternatives to it, so a separate class `@Policy(X)` or a class `@Access` no longer refuses such a route; put a
  check that must hold there into the `IsAuthenticated` group or onto the route.
- `@spinajs/authz-http`: the package config no longer lists `<root>/../node_modules/@spinajs/authz-http/...` for
  controllers when that directory does not exist. Apps no longer log `Directory ... not exists` on every boot. Apps
  that run from a build folder one level below `node_modules` still load the controllers from there.
- `@spinajs/authz-rbac`: a domain whose RBAC database stores have no connection behind `db.Aliases.authz`, or no
  tables, no longer boots and then denies every check with `model_error`. The boot now fails with an
  `AuthzConfigError` that names each store, its `authz.rbac.stores.*` key and the missing connection or table, and
  points to the in-memory stores. Apps with roles in config only and no database set `authz.rbac.stores.assignments:
  ['MemoryAdminAssignmentStore']` and `links: ['MemoryLinkStore']` (or `[]`) and register both classes in DI; the
  recipe is in `docs/authz-rbac/02-database-storage.md`.
- `@spinajs/authz-rbac`: an `authz.rbac.serviceRoles` key without the principal type, such as `{ lan: ['operator'] }`,
  used to be accepted and grant nothing, silently. The key must now be `<type>:<id>` of one principal (`{
  'service:lan': ['operator'] }`); any other key, including a wildcard such as `'service:*'` (which also granted
  nothing), fails the boot with a configuration error naming the key and the expected form.

# Release notes — telemetry: probes without internal detail, a scrape token that reads telemetry only, switches per endpoint

## New

- `@spinajs/telemetry`: the request metrics and each telemetry endpoint can be turned off in configuration. Before, an
  app had to `DI.unregister(TelemetryMiddleware)` and write its own 404 policy. `telemetry.http.enabled: false` stops
  the request metrics (no `http_*` series, empty request statistics); `telemetry.endpoints.<endpoint>.enabled: false`
  makes that endpoint answer 404 to every caller, before any credential check. Both default to `true`.

## Fix

- `@spinajs/telemetry`: a request that no route matched was labelled with its raw path, so every invented URL created
  new `http_requests_total` and `http_request_duration_ms` series. All such requests now share `route="<unmatched>"`
  (`UNMATCHED_ROUTE`). Update any query that selected an unmatched path by its raw value.
- `@spinajs/telemetry`: the anonymous probes no longer show internal detail. A check that throws reads `the check
  threw` in `/telemetry/ready` and its error goes to the log; each check's `data.error` and the process fields of
  `/telemetry/health` (`startedAt`, `uptimeMs`, `pid`, `node`, `version`) are shown only to a caller admitted by the
  new slot `telemetry.auth.policies.probeDetail` (default: `telemetry:read`). Everyone else gets `{ "status": "up" }`
  from `/telemetry/health`. Set `probeDetail` to `'PublicPolicy'` to keep the old answer.
- `@spinajs/telemetry`, `@spinajs/authz-http`: the scrape token `telemetry.auth.token` no longer passes
  `IsAuthenticated` routes of the host app; it reads the telemetry endpoints only. An `authz.http.services` entry
  takes `authenticated: false` to make such a scoped service principal; the bridged telemetry entries use it. An
  explicit `telemetry` entry should set `authenticated: false` too.

# Release notes — scheduler, scheduler-http: runNow with wait cannot hang, step results, markHandled

## New

- `@spinajs/scheduler`, `@spinajs/scheduler-http`: run details return each step's stored value as `steps[].result`,
  with `steps[].resultStored`, which is false when no value was kept (step not succeeded, or value dropped). They
  appear in `SchedulerService.getRun`, `scheduler:run:show --json` and `GET /scheduler/runs/:id` (under
  `scheduler:read`). **Step values stored before this upgrade become readable to `scheduler:read` callers.** Values
  over `scheduler.maxStepResultBytes` (64 KiB) are not stored. Use `ctx.step(name, fn, { persistResult: false })` for
  a value that must not be readable. The fields are additive for readers.
- `@spinajs/scheduler`: new `scheduler.markHandled(name)` for applications that run their jobs once at start-up. Call
  it after the pass and before `scheduler.start()`. It moves the schedule past the occurrences that fell into the
  downtime, without a run, so the loop does not run them a second time. It returns `false` when nothing was due or a
  loop (for example an older replica during a rolling deploy) took the occurrence first. `misfire: 'skip'` alone
  covers only downtimes longer than `misfireThreshold`.

## Fix

- `@spinajs/scheduler`: `runNow(name, { wait: true })` no longer hangs in a process whose scheduler loop is not
  started (`autoStart: false`, a CLI or API-only process). It refuses at once with `SchedulerNotRunning` (409 / exit
  3) and writes no run.
  - Wait with `wait: { timeoutMs }` when a loop on another replica runs the schedules, or run it in the process with
    `runNow` + `scheduler.runLocally(runId)` + `scheduler.idle()`.
  - **Tests that drive an unstarted `Scheduler` with `tickOnce()` while awaiting `runNow({ wait: true })` now get
    `SchedulerNotRunning`:** pass `wait: { timeoutMs }`, or start the run with `runNow` and drive it with `runLocally`
    / `tickOnce()`.
- `@spinajs/scheduler-http`: `POST /scheduler/schedules/:name/runs` with `"wait": true` waits at most
  `scheduler.http.runWaitTimeout` ms (default 30 s), also on a server that runs no scheduler loop itself.
  - It answers 200 with the run when it ended in time.
  - Otherwise it answers 202 `{ runId, run }` with the run not finished yet (`queued`, `running`, `retrying` or
    `emitted`).
  - **On a server whose own loop runs, a run longer than `scheduler.http.runWaitTimeout` (default 30 s) now answers
    202 with the unfinished run, where the request used to stay open until the run ended. Raise the key to wait
    longer.**
- `@spinajs/scheduler`: a schedule that keeps failing no longer writes a warning per run. The first failed run of each
  cause (its error group) warns, and later failures with a cause that already warned log at `debug` until the schedule
  succeeds again. The first success then logs one line, `schedule <name> succeeded again after <n> failure(s)`.
  Attempts that will be retried log at `debug`; the run's final `dead` is the line that warns. Tracked per process.

# Release notes — di: two classes with one name are refused, dispose keeps the module mode, ResolvesAsync

## Breaking changes

- `@spinajs/di`: two different classes with the same name can no longer both be registered. The second registration
  throws `BindException` naming the key and where the two classes differ, instead of being dropped without a word,
  which handed the first class to whoever asked for the second. Rename one; to replace a registered class write
  `DI.register(NewSystemClock).as(SystemClock)`. Two classes with one name and identical source text are still taken
  for one class loaded twice and merged silently, so a package loaded twice (a linked checkout, an install in two
  places) still boots. `npm run check:di-names` checks that no two SpinaJS packages register classes with the same
  name.

## Fix

- `@spinajs/di`: `DI.dispose()`, `DI.clearCache()` and `DI.clear()` no longer switch an ESM process back to CommonJS.
  Before, a second boot in the same process loaded every configuration file with `require` and failed. The flag set by
  `DI.setESMModuleSupport()` now stays until `DI.uncache('__esmMode__')`. A full second boot in one process is still
  not supported (configuration modules stay cached, `@Config` registrations happen at import).
- `@spinajs/di`: a class whose resolve can give a promise without it being an `AsyncService`, e.g. one that injects
  with `@AutoinjectNamedService`, can declare `declare readonly [ResolvesAsync]: true;`. `DI.resolve()` and
  `container.resolve()` are then typed `T | Promise<T>` (lists `T[] | Promise<T[]>`), so `DI.resolve(Mailer).send()`
  no longer compiles and `await` gives the instance. Before, such a resolve was typed as the instance and failed at
  run time. Classes without the marker are typed as before; generic code that writes out `T extends AsyncService ?
  Promise<T> : T` as a resolve's return type must use `ResolveResult<T>` instead.
- `@spinajs/di`: when a module is loaded by path without `require` and without ESM mode, the error now tells a Node
  ESM application first to call `DI.setESMModuleSupport()` at the top of its entry file, before the configuration
  resolves. The module loader for bundled and browser builds is named second. Before, the message led with the bundle
  case.

# Release notes — queue-templates-pdf: PDF renders work again in an ESM application

## Fix

- `@spinajs/queue-templates-pdf`: in an ESM application every `RenderPdfJob` render failed with `Cannot load
  configuration file … CommonJS require is not available`, because ESM mode does not cross into the forked render
  worker. The ESM build of the worker now turns on ESM mode itself. The CommonJS build is unchanged.

# Release notes — orm, orm-cli, orm-http, cli: clearer boot and migration messages, in / exists filters under an or group

## New

- `@spinajs/orm`: `OrmMigrator.migrate()` emits `orm.migrated` `(container, orm, applied)` on the `Orm`'s container
  once a run is done, so code that waited for `di.resolved.Orm` can check the tables again after a migration in the
  same process.

## Fix

- `@spinajs/orm`: calling a static method (`where`, `all`, `get`, ...) on a model the `Orm` never bound, because its
  module was imported after the `Orm` resolved or the `Orm` has not resolved yet, throws `OrmException: Model <Name>
  is not bound to the Orm ...` instead of a bare `Error: Not implemented`. The message says to import the model's
  module before the `Orm` resolves. The READMEs of `scheduler-http`, `configuration-http` and `telemetry` now say that
  installing them turns their config on and what the app has to import first.
- `@spinajs/orm-cli`: `MigrateUpCommand.execute()` reported "migrations applied, but a model has no table"
  (`db.StrictTableCheck`) only through `process.exitCode`, so a script that ran it in-process could not see it without
  comparing exit codes. It now resolves with `{ applied, tableCheckError }`, where `tableCheckError` names each model
  without its table. `npx spinajs migrate-up` still logs the same error and exits `1`.
- `@spinajs/cli`: `CliCommand.execute()` returns `Promise<unknown>`, so a command can resolve with a result for
  in-process callers. The bin ignores it.
- `@spinajs/orm-cli`: a subclass that overrides `MigrateUpCommand.execute()` or `checkModelTables()` has to return the
  inherited result (`return super.execute(options)`), or in-process callers get nothing back.
- `@spinajs/orm`: a planned disconnect (`Orm.dispose()`, `DI.dispose()`, a migration tool closing its `Orm`) is logged
  at `debug` instead of `warn`. `connection <name> is disconnected (was connected)` no longer shows up as a warning on
  every start. A connection lost after the last reconnect attempt is still logged at `warn`. A driver subclass that
  overrides the protected `setState()` should forward its new second argument.
- `@spinajs/orm`: the `Orm` of a migration tool (`resolveMigrationTool()`, `npx spinajs migrate-up`) logs one warning
  listing every model table that does not exist yet, instead of one warning per model. An application boot still warns
  per model, or fails under `db.StrictTableCheck`, as before.
- `@spinajs/orm`: the error for a connection whose driver is not registered reads `ORM connection driver <Driver> not
  registered`; it was misspelt `registerd`. The CLI docs now say that the `spinajs` bin imports only config files and
  command files, so the ORM driver and packages with migrations must be imported from a config file.
- `@spinajs/orm-http`: the filter operators `in`, `nin`, `exists`, `n-exists`, `in-set` and `nin-set` work inside an
  `or` group, at the top level and nested. Before, any such filter answered 500 with `Cannot read properties of
  undefined (reading 'whereIn')`.
- `@spinajs/cli`: the `spinajs` bin ran bootstrappers only before the configuration boots, so a bootstrapper
  registered by a module that a config file imports never ran under the CLI. The bin now runs the bootstrappers
  registered while the configuration booted, once each, after it. The first pass is unchanged, so the configuration
  schemas bootstrappers register still fail the boot on a refused value. Application entry points that run
  bootstrappers themselves should do the same; see "Who runs bootstrappers" in the `@spinajs/di` docs.

# Release notes — log, log-common, reflection: an error passed after the message is written, JSON target by level, quieter directory scan

## New

- `@spinajs/log`: `JsonTarget` accepts `stream: 'by-level'`, which sends `warn`, `error`, `fatal` and `security` to
  stderr and the other levels to stdout, as `ConsoleTarget` does. The default stays `'stdout'`.

## Fix

- `@spinajs/log-common`: `log.warn('read failed', err)` printed `read failed {}` and dropped the error. An `Error`
  passed after the message and its format arguments now becomes the entry's `error`, like `log.warn(err, 'read
  failed')`: text layouts print its message through `${error:message}`, JSON targets get its message and stack. Text
  that was printed before stays (an error's enumerable fields or `toJSON()` output); an `Error` filled into a `%s`
  specifier is unchanged.
- `@spinajs/reflection`: `@ListFromFiles` / `@ResolveFromFiles` warned `Directory ... not exists` for every missing
  entry of a `system.dirs` list. Every `spinajs` run therefore warned once per installed package that ships commands,
  and an application boot did the same for its scanned directories, because each package lists two possible install
  locations. A missing directory inside `node_modules` is now logged at `debug`; one outside it, which the application
  configured, still warns.

# Release notes — authz-orm: access marks in a populate callback that would not filter throw

## Security fix

- `@spinajs/authz-orm`: `.accessible()`, `.within()` and `.withAccess()` called in the populate callback of a
  belongs-to or many-to-many relation were dropped without a word, so the related rows came back unfiltered: a
  belongs-to query is merged into the parent query and a many-to-many relation runs its junction query instead. On a
  `@Recursive` relation the recursive part of the query is built without the where, so its descendants came back
  unfiltered. These calls now throw `AuthzConfigError` naming the relation and saying what to do instead. A
  many-to-many list's own `populate(cb)` (`campaign.tags.populate(...)`) throws too and names the junction model's
  belongs-to to the target, because the list loads through its junction model. The same calls in a join callback
  (`leftJoin(relation, on, queryCallback)`) throw as well, since the join query is merged into the parent.

## Behaviour change

- Code that made such a call now throws: filter the parent query, populate through a has-many relation (which runs
  its own query and keeps filtering as before), or load the related rows with their own `.accessible()` query.

# Release notes — orm: an orWhere in a belongs-to populate callback cannot widen the query

## Security fix

- `@spinajs/orm`: the conditions of a belongs-to populate callback were appended flat to the parent query's WHERE,
  so `populate('Order', function () { this.where(a).orWhere(b) })` compiled to `WHERE <caller> AND a OR b`. The `OR`
  widened the query past the caller's own conditions and past any condition a `beforeQueryExecution` middleware
  added, such as an `@spinajs/authz-orm` `.accessible()` access plan: a principal could read rows its policy denies.
  The callback's conditions now arrive as one parenthesised AND group: `WHERE <caller> AND ( a OR b )`. A nested
  belongs-to populate's conditions sit inside the group of their parent relation. Aggregate conditions, which compile
  into HAVING, stay where they were. A callback without `orWhere` returns the same rows as before; only the SQL text
  gains the parentheses.

## New

- `@spinajs/orm`: `WhereBuilder.adopt(statements)` appends statements built on another builder. A clone copies them
  without rebinding them to the copy, so they keep reading the builder they were built on: its alias, the parents
  `outer()` walks, and the context of a `Lazy` callback. `ISelectQueryBuilder.mergeStatementsAsGroup()` merges a
  builder's WHERE statements as such a group.

# Release notes — orm-http: list scope, column projection, deeper filter groups

## Packages

`@spinajs/orm-http`, `@spinajs/http-swagger`. No breaking changes.

## New

- `readList(model, request, options)` takes `scope` (restricts the count, the page and the aggregates alike, e.g. with
  `.accessible()`), `columns` (a projection that also refuses filters, sorts, groups and measures on hidden columns) and
  `signal` (checked before each statement). See
  [Lists and includes](docs/orm-http/12-lists-and-includes.md#scope-projection-and-cancellation).
- `@FilterGroupDepth(n)` lets a model's filter schema nest groups up to `MAX_FILTER_GROUP_DEPTH` (4) levels; without it
  the schema is unchanged. `filterSchemaFor(columns, model?, maxDepth?)` takes the depth as its third argument. See
  [Filtering](docs/orm-http/03-filtering.md#nested-groups).
- The OpenAPI document describes a filter value as any number, not only an integer: a float or decimal column already
  took a decimal value.
- Documented semantics: literal LIKE values, null columns and negated operators, `empty`, `count` with a column, null and
  empty groups, page size limits. See [Filtering](docs/orm-http/03-filtering.md#semantics),
  [Pagination and ordering](docs/orm-http/05-pagination-and-order.md#limits) and
  [Aggregates](docs/orm-http/11-aggregates.md#semantics).

# Release notes — orm-http, http-swagger: list queries (negated operators, multi-column sorting, aggregates, includes, readList)

## Packages

`@spinajs/orm-http`, `@spinajs/http-swagger`. No API is removed; check the points below before upgrading.

## Behaviour note

- A model that marks a relation `@Includable()` makes `@FromModel` refuse every other relation in `?include=` with
  `400`. A model with no `@Includable` relation keeps populating any relation named, as before.

## What to check before upgrading

- A filter group that carries `"not": true` is now negated. Before, the group schema did not know `not`, so the flag
  was accepted and ignored, and the group matched as written; the same request now answers the rows the group does not
  match. Search clients that send `not` on a group, and drop it where it was never meant.
- `FilterableOperators` gains `nlike`, `nb-like`, `ne-like`, `empty` and `nempty`. Code that keeps an exhaustive
  `Record<FilterableOperators, …>` or an exhaustive `switch` over it stops compiling until it handles the five new
  operators.
- `MAX_FILTERS` (100) now counts the conditions and groups of a filter at every depth, not only the top-level list. A
  request whose nested groups add up to more than 100 entries is refused with `400`.
- `readList` refuses a `scope` that returns a promise with `InvalidOption`: what an async scope adds after an `await`
  would miss the statement. A scope that returns the builder, such as `(q) => q.where(...)`, is unaffected.
- `@Aggregate(Model)` over a model with no `@Groupable` and no `@Aggregatable` column answered `500` to every request,
  because its schema did not compile; it now counts rows and answers `400` to a request that names a column.
  `Model.aggregateSchema()` of such a model compiles.
- The OpenAPI description of the `aggregate` query parameter moves from `schema` to `content['application/json']`, as
  the server reads one JSON string, and carries the limits the server validates: `additionalProperties: false`,
  `maxItems`, `uniqueItems` and lower-case `order`. Regenerate clients built from the document: they sent the object
  exploded into `?groupBy=…&measures=…`. `registerOpenApiParamType` takes an optional `contentType` on a header, query,
  path or cookie description, which documents the value under `content` instead of `schema`; registrations without it
  are unchanged.

## New

- Filter operators `nlike`, `nb-like`, `ne-like` (does not contain, end with, begin with), `empty` and `nempty` (null or
  empty text, and the rest), and `"not": true` on a filter group. See [Filtering](docs/orm-http/03-filtering.md).
- `SortingDTO` and `readSorting` for several sort columns, the fallback column last; `@Sortable()` and
  `Model.sortableColumns()`, the filterable table columns by default. See
  [Pagination and ordering](docs/orm-http/05-pagination-and-order.md#multi-column-sorting).
- `@Groupable()`, `@Aggregatable([...])`, `@Aggregate(Model)`, `SelectQueryBuilder.aggregate()` and
  `readAggregateRows`: grouped sums, averages, minimums, maximums and counts over the filtered rows. See
  [Aggregates](docs/orm-http/11-aggregates.md).
- `@Includable()`, `@Include(Model)` and `readInclude`: an allow-list of the relations a request may load. See
  [Lists and includes](docs/orm-http/12-lists-and-includes.md).
- `readList(model, request, options)`: one page, the total and the aggregates of a model in SQL; `ListResponseDTO` and
  `listResponseSchema` type the answer. See [Lists and includes](docs/orm-http/12-lists-and-includes.md).
- `@spinajs/http-swagger` documents the `@Aggregate` and `@Include` arguments as query parameters naming the model's
  allowed columns, functions and relations.

# Release notes — orm-sql: where(), whereIn() and BETWEEN convert a bound value the same way

## Behaviour change

- `@spinajs/orm-sql`: a value bound against a column without a declared converter is converted the same way in
  `where()`, `whereIn()` / `whereNotIn()` and BETWEEN: by the value's class, which now also sees the model's column in
  `whereIn()` and BETWEEN. Before, a `Date` or `DateTime` bound against an undecorated numeric column was written as Unix
  seconds by `where()` on MySQL, PostgreSQL and MSSQL (except MSSQL `numeric` and `real`), but as datetime text by
  `whereIn()` and BETWEEN, so `whereIn('At', [dt])` found no row and BETWEEN compared text with numbers. On SQLite all
  three wrote text, because the declared type was not recognised as numeric (see "orm-sqlite: @DateTime writes Unix
  seconds into a numeric column" below). All three now bind Unix seconds against a numeric column: on SQLite `INTEGER`,
  `REAL`, `NUMERIC` and the other numeric spellings, on MySQL and MSSQL the integer, `decimal`, `float` and `double`
  types (still not MSSQL `numeric` and `real`), on PostgreSQL `int2` .. `int8`, `numeric`, `float4` and `float8`.
  Against any other column they bind the dialect's datetime text, as `where()` did; on PostgreSQL
  a `DateTime` against a `date` column binds the calendar day in all three. Checked on SQLite and in compiled
  MySQL-dialect SQL; MySQL, PostgreSQL and MSSQL were not run against a server. `where('Flag', false)` on a column
  without a converter now binds `0`, as `true` bound `1` and `whereIn()` did. A wrapped column (`Wrapper.Date(...)`)
  keeps its handling.

> Docs: `docs/orm/04-converters-and-hydration.md`, `docs/orm/05-query-builder.md`, `docs/orm-sql/03-statements.md`,
> `docs/orm-sqlite/06-query-dialect.md`.

# Release notes — orm, orm-sql, orm-mysql, orm-postgres: @DateTime({ unit: 'milliseconds' })

## New

- `@spinajs/orm`, `@spinajs/orm-sql`: `@DateTime({ unit: 'milliseconds' })` stores epoch milliseconds in a numeric
  column. The unit applies to writes, reads and to `where()`, `whereIn()` and BETWEEN bindings, where a `DateTime` and a
  plain number are both written as whole milliseconds: a fraction of a millisecond is floored. The default stays
  `'seconds'`; any other value throws `InvalidArgument`. `toJSON()` still emits ISO 8601.
  `toInstant()` and `instantFromDb()` take an optional `unit` argument; `DateTimeUnit` and `IDateTimeConverterOptions`
  are exported. Numeric text from the driver (pg `int8`, MSSQL `bigint`, mysql2 `DECIMAL`), which read as `null`, is
  now read in the column's unit when it is neither ISO 8601 nor SQL datetime text. `DateTimeHydrator` of `@spinajs/http`
  still reads a numeric route argument as Unix seconds.

  On SQLite, convert the text rows of a column you switch to milliseconds once, here column `At` of table `t`, after
  fixing the rows that `SELECT Id, At FROM t WHERE typeof(At) = 'text' AND strftime('%s', At) IS NULL;` lists:

  ```sql
  -- a column you switch to @DateTime({ unit: 'milliseconds' })
  UPDATE t SET At = CAST(strftime('%s', At) AS INTEGER) * 1000 + CAST(substr(strftime('%f', At), 4) AS INTEGER) WHERE typeof(At) = 'text' AND strftime('%s', At) IS NOT NULL;
  ```

  `'2026-11-13T23:26:44.654Z'` becomes `1794612404654`, `'2026-11-13 23:26:46.001'` becomes `1794612406001`; integer rows
  are left alone.
- `@spinajs/orm`: `@DateTime({ nullable: true })` accepts a property typed `DateTime | null`. Before, it threw at class
  definition, because TypeScript emits `Object` as the design type of that union.
- `@spinajs/orm-sql`: `SqlDatetimeValueConverter` decides whether a column is numeric in the protected
  `isNumericColumn(column)`. A dialect whose driver reports other type names overrides it, as the PostgreSQL and SQLite
  converters do, and so shares the unit handling instead of its own write branch.

## Fixes

- `@spinajs/orm-sql`: a single `where()` value now reaches the column's declared converter with the options its
  decorator stored, as `whereIn()` values and BETWEEN bounds do; before, it passed `null`. This matters for a custom
  converter that reads its options.

> Docs: `docs/http/06-argument-hydrators.md`, `docs/orm/04-converters-and-hydration.md`,
> `docs/orm-sql/05-value-converters-and-defaults.md`, `docs/orm-sqlite/04-schema-and-ddl.md`.

# Release notes — orm-sqlite: @DateTime writes Unix seconds into a numeric column

## Breaking changes

- `@spinajs/orm-sqlite`: `@DateTime()`, `@CreatedAt()`, `@UpdatedAt()`, `@SoftDelete()` and `@Archived()` all attach
  `DatetimeValueConverter`, which writes Unix seconds into a numeric column. The shared converter of `@spinajs/orm-sql`
  compares the reported column type with a lower-case list, and SQLite reports the type as declared. The schema builder
  declares `INTEGER`, `REAL` and `DECIMAL`, so on SQLite every such column received ISO text next to its integers. SQLite
  sorts all text above all numbers, so `where('At', '>=', ...)`, `orderBy('At')` and the soft-delete and archive filters
  returned wrong rows. The driver now registers its own `SqliteDatetimeValueConverter`. It compares the declared type in
  any case, without a `(...)` size and without `unsigned`, `signed` and `zerofill`, with SQLite's numeric type names:
  `INT`, `INTEGER`, `TINYINT`, `SMALLINT`, `MEDIUMINT`, `BIGINT`, `UNSIGNED BIG INT`, `INT2`, `INT8`, `REAL`, `DOUBLE`,
  `DOUBLE PRECISION`, `FLOAT`, `NUMERIC` and `DECIMAL`. A column declared so, for example `INTEGER`, `BIGINT(20)`,
  `INTEGER UNSIGNED` or `DECIMAL(10,0)`, now receives Unix seconds where it received ISO text. `DATETIME`, `TIMESTAMP`,
  `DATE` and `TEXT` columns keep ISO text. MySQL, PostgreSQL and MSSQL are unchanged, and so is `@spinajs/orm-sql`.

  The timestamp decorators always write seconds. Reads accept both forms, but comparisons and ordering need one.
  **Action needed:** convert the text rows of such a column once before upgrading, here column `At` of table `t`. First
  list the text that `strftime` cannot read; fix or delete those rows by hand:

  ```sql
  SELECT Id, At FROM t WHERE typeof(At) = 'text' AND strftime('%s', At) IS NULL;
  ```

  Then convert:

  ```sql
  -- Unix seconds: the default, and what the timestamp decorators write
  UPDATE t SET At = CAST(strftime('%s', At) AS INTEGER) WHERE typeof(At) = 'text' AND strftime('%s', At) IS NOT NULL;
  ```

  `'2026-11-13T23:26:44.654Z'` becomes `1794612404`, `'2026-11-13 23:26:46.001'` becomes `1794612406`; integer rows are
  left alone. Without the `IS NOT NULL` guard, text that `strftime` cannot read becomes NULL in a nullable column, and in
  a `NOT NULL` column the whole `UPDATE` fails and converts nothing.

## New

- `@spinajs/orm-sqlite`: `SqliteDatetimeValueConverter`, registered as `DatetimeValueConverter` in place of
  `IsoDatetimeValueConverter`, which it extends.

> Docs: `docs/orm-sqlite/04-schema-and-ddl.md`, `docs/orm-sqlite/07-extending-the-driver.md`,
> `docs/orm/04-converters-and-hydration.md`.

# Release notes — orm-http: filter values are checked against the operator and the column

## Behaviour change

- `@spinajs/orm-http`: `@Filter()` checks each filter value against its operator and its column. Before, every column
  accepted a string, an integer, a boolean or an array for any operator: `eq [1]` and `gte "abc"` on an integer column
  were accepted and reached the query, `between [1]` failed in the database with a 500, and a `null` value was coerced to
  `""` and compared with that. Now each operator takes its own shape:
  - `eq`, `neq`, `gt`, `gte`, `lt`, `lte`: one value of the column's type;
  - `like`, `b-like`, `e-like`, `regexp`: a string;
  - `in`, `nin`, `in-set`, `nin-set`: a non-empty array of values of the column's type;
  - `between`, `notbetween`: an array of exactly two;
  - `isnull`, `notnull`, `exists`, `n-exists`: no value.

  The column's type comes from the new `value` schema (`@Filterable({ operators, query, aggregate, value })`, or `value`
  in an `IColumnFilter`), else from the model column's JSON schema (a `Relation.Column` filter reads the related model's
  column), else any scalar. A value is coerced only to the type of its own column: `"20"` for an integer column becomes
  `20`, `"05"` for a text column stays `"05"`. A malformed filter that answered 200 or 500 now answers 400.
- Over `@Filter()`, a typed value is never `null`, alone or as a member of a list or pair, also when the declared
  `value` schema allows `null`: the request answers 400. Filter with `isnull` / `notnull` instead. A `like` value of
  `null` is coerced to `""`, which `filter()` refuses as an empty pattern, also with 400.
- The `@Filter()` schema refuses more than 100 top-level filters (`maxItems`, the `MAX_FILTERS` that `filter()`
  applies): the request answers 400 from validation, before `filter()` runs. The answer was already 400. The filters
  of a nested group are not limited by either.
- Called from code, `filter()` keeps the 3.0.29 handling of `null`: `eq null` and `neq null` compile to `IS NULL` /
  `IS NOT NULL`, and `null` for `gt` .. `lte` throws `InvalidArgument`. It now refuses an array for `eq` .. `lte` with
  `InvalidArgument` (`SINGLE_VALUE_REQUIRED`).
- A column with a custom `query` function, and a virtual filter-only column, stay loose unless they declare `value`: they
  take any value except an object, for every operator, uncoerced. Such a column now receives `null` as `null` and a
  fraction as a number, where coercion used to hand it `""` and a string. A query function that tested for `""` tests for
  `null` now.
- The filter value of a column with `@DateTime()`, `@CreatedAt()`, `@UpdatedAt()`, `@SoftDelete()` or `@Archived()` must
  be a full RFC 3339 date-time such as `2024-01-01T00:00:00Z`, also when the column stores numbers. A date alone
  (`2024-01-01`) or a number answers 400.

## New

- `@spinajs/orm-http`: the options form `@Filterable({ operators, query?, aggregate?, value? })` (`IFilterableOptions`),
  `IColumnFilter.value`, `FILTER_OPERATOR_GROUPS`, `filterSchemaFor(columns, model?)` and `MAX_FILTERS`.

## Known

- The OpenAPI document of `@spinajs/http-swagger` describes the filter `Value` as before; it does not publish the
  per-operator value shapes `@Filter()` now enforces.
- On PostgreSQL the model JSON schema does not map the type names the driver reports for integer, float and boolean
  columns (`int2` .. `int8`, `float4`, `float8`, `bool`), so an `@Filter()` value on such a column is checked as a string
  instead of the column's type (`"abc"` passes, a number is coerced to text).

> Docs: `docs/orm-http/03-filtering.md`, `docs/orm-http/07-custom-filter-columns.md`,
> `docs/orm-http/08-custom-route-args-and-hydrators.md`.

# Release notes — orm: the model JSON schema reads SQL column types in any case

## Behaviour change

- `@spinajs/orm`: the model JSON schema looked a column's type up verbatim, and SQLite reports types as declared, so
  every SQLite column fell back to `{ type: 'string' }`. Types are now read in any case, without a `(...)` size and without
  `unsigned`, `signed` and `zerofill`, and `integer`, `big int`, `real` and `numeric` are known. On SQLite, `INTEGER` and
  `INTEGER UNSIGNED` columns now publish `integer`, `REAL`, `DECIMAL(...)` and `NUMERIC` columns `number`, and `BOOLEAN`
  columns `boolean`, in `descriptor.Schema`, `descriptor.ResponseSchema`, the validation of a model taken as a request
  body and the OpenAPI document. On MSSQL, `real` and `numeric` columns, and on PostgreSQL `numeric` columns in the
  request schema, become `number` instead of `string`. Driver response overrides still apply. `columnToSchema()` is now
  exported; it returns the exported `IColumnJsonSchema` and reads the keys of `overrides` in any case.

## New

- `@spinajs/orm`: `normalizeSqlType()` is exported: the spelling the model JSON schema compares a column type in (lower
  case, without a `(...)` size and without `unsigned`, `signed` and `zerofill`). Use it before comparing
  `IColumnDescriptor.Type` with a type list of your own.

## Known

- On PostgreSQL the driver reports the type names `int2`, `int4`, `int8`, `float4`, `float8` and `bool`, which the model
  JSON schema does not map: integer, float and boolean columns there still publish `{ type: 'string' }`. `@DateTime()`
  on the integer and float columns is not affected; it writes Unix seconds.

> Docs: `docs/orm/11-json-schema.md`.

# Release notes — orm, orm-sql, orm-http: where() with BETWEEN binds the pair

## Behaviour change

- `@spinajs/orm-http`: called from code, `filter()` refuses a `between` / `notbetween` array of more than two values with
  `InvalidArgument` (`LENGTH_TOO_LONG`).

## Fixes

- `@spinajs/orm`, `@spinajs/orm-sql`, `@spinajs/orm-http`: `where(column, 'between', [from, to])` (also `not between`,
  `orWhere()`, `andWhere()`) compiled to `column BETWEEN ?` with the whole pair bound as one value, so every database
  refused it and every orm-http `between` / `notbetween` filter answered 500. It now compiles to `BETWEEN ? AND ?`,
  converts each bound like a `whereIn()` value (a `@DateTime` column takes `DateTime` bounds), qualifies the column with
  the query alias also after `populate()`, and keeps the `OR` of `orWhere()`. A model instance as a bound binds its
  primary key; one with a composite key throws `InvalidArgument`. A `RawQuery` as the whole range
  (`RawQuery.create('? AND ?', [1, 2])`) still works; a `RawQuery` as one member of the pair throws `InvalidArgument`, as
  does any value that is not an array of exactly two members or holds `null`, `undefined` or `NaN`. A `@Filterable`
  query function written to rewrite `between` can be dropped.
- `@spinajs/orm-sql`: `whereIn()` / `whereNotIn()` values and BETWEEN bounds now reach the column's declared converter
  with the options its decorator stored; before, `whereIn()` passed `null`. This matters for a custom converter that
  reads its options. On a `@Bool({ nullable: true })` column, `whereIn('Flag', [null, true])` therefore binds NULL,
  which matches no row, so it finds only the `true` rows: use `whereNull('Flag')` for the NULL rows.

> Docs: `docs/orm/04-converters-and-hydration.md`, `docs/orm/05-query-builder.md`, `docs/orm-http/03-filtering.md`.

# Release notes — orm, orm-sql: @Bool({ nullable: true })

## New

- `@spinajs/orm`, `@spinajs/orm-sql`: `@Bool({ nullable: true })` maps a `boolean | null` property. Before, `@Bool()`
  threw at class definition (`must be boolean type, but is Object`), and the converter read NULL as `false` and wrote
  `null` as `0`, so "unknown" was stored and read as "false". With the option NULL stays `null` on insert, update,
  hydrate and `toJSON()` / `dehydrate()`. Without it nothing changes. `where('Flag', null)` finds the NULL rows with or
  without the option. A hand-written nullable boolean converter can be replaced by the option; `IBoolConverterOptions`
  is exported.

> Docs: `docs/orm/04-converters-and-hydration.md`, `docs/orm-sql/05-value-converters-and-defaults.md`.

# Release notes — orm-sqlite: ForeignKeys connection option

## New

- `@spinajs/orm-sqlite`: `ForeignKeys` connection option (`db.Connections[]`), default `false`. SQLite enforces foreign
  keys only with `PRAGMA foreign_keys = ON` on each connection, and the driver never sent it, so the foreign keys that
  migrations declare were not enforced. With `ForeignKeys: true` the driver runs the pragma on the writer and reads it
  back before any statement can use the handle, on connect and on every health-check reconnect; the connect fails with
  `OrmException` when the SQLite build ignores the pragma. The workaround the docs showed, a driver subclass that sends
  the pragma after `super.connect()`, left a window in which a write could store an orphan row; it still works, and the
  option replaces it. With the option on, altering a column (`.modify()`) of a table another table references throws
  `NotSupported`, and `dropTable()` of a referenced table deletes the referencing rows under `ON DELETE CASCADE` or is
  rejected with `ConstraintViolation` while they exist. To change such a table, switch the pragma off around the change,
  outside any transaction: see `docs/orm-sqlite/04-schema-and-ddl.md`.

> Docs: `docs/orm/01-connections.md`, `docs/orm-sqlite/01-connection.md`, `docs/orm-sqlite/04-schema-and-ddl.md`,
> `docs/orm-sqlite/07-extending-the-driver.md`.

# Release notes — orm: query() with a belongs-to populate keeps the owner's columns

## Fixes

- `@spinajs/orm`: `Model.query().populate('<belongsTo>')` returned owners whose own columns were all `null` (only the
  relation was filled), and ordering by an owner column such as `Id` failed as ambiguous. A dotted
  `Model.query().where('Relation.Column', x)` and orm-http's `Model.filter()` on a `Relation.Column` did the same.
  `query()` now selects all owner columns under a belongs-to populate, as `select()` and `where()` do. An explicit column
  list (`query().select('Id').populate(...)`) is kept. Calling `select()` before `populate()` as a workaround still
  works.

> Docs: `docs/orm/05-query-builder.md`, `docs/orm/06-relations.md`.

# Release notes — orm: a NULL belongs-to stays empty under a nested populate

## Fixes

- `@spinajs/orm`: a belongs-to whose foreign key is NULL is now empty (`Value` is `undefined`, `Populated` is `true`) also
  when a relation is populated under it: `populate('Plan.Forecast')`, or three levels such as `populate('B.C.D')`. Before,
  the nested populate made the hydrator build a model whose every column was null, so "is there a plan?" answered yes. A
  belongs-to row whose values are all `null` or `undefined` counts as absent; before, only `null` did, so `hydrate()` with
  a hand-built `{ B: { Name: undefined } }` built a `B` model and now leaves `B` empty.

# Release notes — orm: OrmException prints its message

## Fixes

- `@spinajs/orm`: `String(error)`, template literals and loggers printed `OrmException` and its subclasses
  (`OrmNotFoundException`, `NoRowsAffected`, `MigrationLockLostException`, ...) as `undefined`. They now print
  `<Name>: <message>`, since the empty `toString()` override is gone.

# Release notes — orm-mssql: the repository builds from source again

## Fixes

- `@spinajs/orm-mssql`: imports `MigrationLock`, which the driver used without importing, so the repository builds from
  source again.

# Release notes — validation: coerced infinities and comparisons that throw

## Security fix

- `@spinajs/validation`: with `coerceTypes` (on by default), the strings `'Infinity'`, `'-Infinity'` and `'1e400'`
  coerced to non-finite numbers that passed every number rule. Ajv checks the type before it coerces, and runs
  `minimum`, `maximum` and `multipleOf` on finite numbers only, so `{ type: 'integer', minimum: 0, maximum: 100 }`
  accepted `'-Infinity'` from a query string, a form field or a JSON body, for every `@Schema`-validated input.
  Ajv's `strictNumbers` did not help: it is on by default and checks the value before coercion. `DataValidator` now
  fails a non-finite number with a `type` error at the field wherever the schema type allows `number` or `integer`,
  after coercion. After a successful validation it also refuses any other non-finite number left in the data, with
  a `type` error at its path: a JSON `1e400` under a schema without a `type`, or a value an `if`, an `anyOf`/`oneOf`
  branch or a `not` coerced before it failed. JSON carries a non-finite number only through coercion or such a
  literal, so no other request input is refused. A value built in code that holds `Infinity` or `NaN` is refused
  too: a `@Schema` DTO with `max = Infinity`, scheduler params, configuration-http values. At most 100 are listed;
  the last error's message says when there are more; a path holds at most 64 segments and 1024 characters, a
  longer one keeps its leading segments and ends with `/…`. Finite values, `1e300`
  included, and the coercion itself are unchanged.

## Fixes

- `@spinajs/validation`: a JSON object with its own `valueOf` or `toString` key, such as `{"valueOf":1}`, made
  `const` and `enum` with an object value, `uniqueItems` over objects and `uniqueItemProperties` throw
  `TypeError: a.valueOf is not a function`. `DataValidator.validate()` passed it on, so any client could make a route
  answer 500. These keywords now compare a plain object by its own keys: the value fails or passes the rule like any
  other, and the route answers 400 naming the field.
- Apart from the two fixes, verdicts, errors and error order stay Ajv's (each replaced keyword keeps its rule
  position), with three exceptions: `uniqueItems` over strings finds a repeated `"__proto__"`; two `{"constructor":{}}` values now compare
  equal (Ajv compared the `constructor` values by identity) under `const`, `enum` and `uniqueItems`; a value nested
  more than about 101 000 levels deep throws a `RangeError` where Ajv overflowed the stack at about 9 000.
- Both fixes reach every `DataValidator` consumer: `@spinajs/http` route arguments, `@spinajs/http-socket` payloads,
  `@spinajs/configuration-http` values and uploads, `@spinajs/scheduler` params. A subclass that overrides
  `createAjv()` keeps them only when it starts from `super.createAjv()`; `createAjv()` throws at boot when the
  installed Ajv no longer has the rule shape the fix relies on. The separate Ajv of `@spinajs/configuration`
  (config files, env, the DB source) is not changed.

- Known, pre-existing in Ajv: a recursive union such as `type T = number | T[]` under `coerceTypes: 'array'` wraps
  a string into an array of itself until the stack runs out. `DataValidator` now answers that as a validation error at
  the root (`keyword: 'maxDepth'`, "the value is nested too deeply to validate") instead of throwing, so http answers
  400 with no stack; only a `RangeError` is caught. Each such request still costs Ajv's recursion (about 15 ms);
  unrolling recursive `$ref`s on coercing instances is a later task.

> Docs: `docs/validation/01-validating-data.md`, `docs/validation/02-validator-options.md`,
> `docs/validation/08-customizing-the-validator.md`.
# Release notes — orm-mysql: TimeZone connection option, server zone by default

## Behaviour change

- `@spinajs/orm-mysql`: 3.0 pinned every connection to UTC (`SET time_zone = '+00:00'`, `mysql2` `timezone: 'Z'`,
  datetimes written as the UTC wall clock, `driver.now()` = `UTC_TIMESTAMP(3)`). On a server running in a local zone
  that moved every date computed in SQL: `FROM_UNIXTIME()`, `DATE()`, `NOW()` in views, events and raw queries gave
  UTC results, so a value stored at local midnight on the 1st landed on the last day of the previous month.
- New connection option `TimeZone`:
  - `SYSTEM` (default): no `SET time_zone`; the session keeps the server's zone, `mysql2` reads and writes datetimes in
    the node process zone, `driver.now()` is `NOW(3)`. The process and the server must run in the same zone. This is
    how 2.x behaved.
  - `UTC` (also `Z`, `+00:00`): the 3.0 behaviour.
  - an offset `±HH:MM`: that offset on the session, in `mysql2` and in the datetime text. It does not follow daylight
    saving time.
  - anything else, a named zone included, fails the driver resolve with `OrmException`.
- **Action needed:** a 3.0.x application that wants to keep UTC sessions sets `TimeZone: 'UTC'` on its MySQL
  connections. Datetimes a 3.0.x application wrote in UTC into a server running in a local zone are read back shifted
  by the zone offset under `SYSTEM`; set `TimeZone: 'UTC'` on that connection, or convert those rows.
- `openDedicatedConnection()` now sets the session zone too (`UTC` or an offset), as pooled connections do.

## Fixes

- `@spinajs/orm-mysql`: `MySqlDatetimeValueConverter` is registered per connection, bound to its `TimeZone`; it writes
  the session wall clock and reads text without an offset in the same zone. `MySqlSessionNowExpression` (`NOW(3)`)
  is `driver.now()` outside UTC.
- `@spinajs/orm`: `IDriverOptions.TimeZone`.

# Release notes — orm-http: like filter values match literally

## Security fix

- `@spinajs/orm-http`: the `like`, `b-like` and `e-like` filter operators put the client's value into the `LIKE`
  pattern unescaped. A client sending `%` as the value matched every row, `_` matched any one character, and on
  MySQL and PostgreSQL a backslash escaped the next character. The value is now matched literally: `%`, `_` (and `[`
  on MSSQL) match only themselves, a backslash is no longer an escape, and the condition carries `ESCAPE '~'`. Case
  sensitivity is unchanged.
- Clients that sent `%` or `_` in a like value on purpose, to get wildcard matching, no longer get it.
- **Not fixed by upgrading:** a `query` function of your own, on `@Filterable(..., query)` or `IColumnFilter.query`,
  that builds the pattern from the client's value (`` `%${value}%` ``) stays vulnerable until it passes
  `LikeLiteral.contains(value)` (or `startsWith` / `endsWith`) instead. See `docs/orm-http/07-custom-filter-columns.md`.
- `@spinajs/users-http`: the `user:niceName` filter of the admin user listing had the same flaw in its own query and
  is fixed the same way.

## Fixes

- `@spinajs/orm`: `LikeLiteral.contains(text)`, `LikeLiteral.startsWith(text)` and `LikeLiteral.endsWith(text)` are a
  `like` operand matched literally: `where('Name', 'like', LikeLiteral.contains(term))`. Each dialect escapes its own
  wildcards (`MsSqlWhereStatement` in `@spinajs/orm-mssql` adds `[`). A plain string operand of `like` is still a raw
  pattern. Use it in a custom `@Filterable` / `IColumnFilter` `query` that builds a `LIKE` from the client's value.

## Unchanged on purpose

- `b-like` matches values **ending** with the filter value and `e-like` values **beginning** with it, the reverse of
  what the names suggest. Clients rely on this, so the meaning stays; it is now documented and pinned by tests.
- A `like`, `b-like` or `e-like` filter with a `null` or `undefined` value searches for the text `"null"` /
  `"undefined"`, as before.

## Known

- The `regexp` filter operator binds the client's value as a regular expression, unchanged in this release: a
  pattern such as `.*` matches every row, and PostgreSQL applies no time limit to a regular expression. Offer
  `regexp` only on columns where that is acceptable.
# Release notes — orm, orm-cli: migrations are an explicit deploy step

> Release 3.1.0. Packages: orm, orm-cli, orm-postgres, orm-mysql, orm-mssql; the CLI commands of authn-keys, authn-local,
> authn-orm, authn-token, authn-totp, authz-orm, authz-rbac, scheduler, upload and users; electron, configuration-db-source.
>
> Docs: `docs/orm/10-migrations.md` ("Deploying migrations", "Boot check", "Locking", "Tests", "Migration: 3.1.0"),
> `docs/orm-cli/01-applying-migrations.md`, `docs/orm-cli/09-seeding.md`, `docs/orm-cli/06-cli-orm.md`.

## Breaking changes

- `Orm.resolve()` no longer applies migrations or runs `data()` seeds. It asks each connection's `Migration.Service` for its
  status (`status()` with `readOnly`) and fails with `PendingMigrationsException` while a migration is pending or failed. The
  message names the migrations, their connections and `npx spinajs migrate-up` (and `migrate-status` / `migrate-resolve` for a
  FAILED one). The connections it opened are closed and no `Orm` is cached.
- `Migration.OnStartup` is removed, from `IDriverOptions` too: a TypeScript configuration typed with it no longer compiles,
  and a configuration that still sets it, with any value, fails the boot with an `OrmException` naming each key and
  `npx spinajs migrate-up`. A migration tool's boot does not read the key, so `migrate-up` still runs on a 3.0 configuration.
- `Orm.Migrator`, `IOrmMigratorOptions`, `OrmMigrator.MigrateOnStartup`, `OrmMigrator.boot()` / `ready()` and
  `IMigrationUpOptions.force` are removed. `OrmMigrator` is constructed over its `Orm` (`constructor(Orm: Orm)`, the public
  read-only `OrmMigrator.Orm`), and `resolveMigrationTool()` builds it: it resolves `OrmMigrationGuard` with
  `[{ Enabled: false }]`, then the `Orm`, then `OrmMigrator` with `[orm]`. It must run before anything resolves the `Orm` in its
  container, and it now refuses a cached `OrmMigrator` left over an `Orm` that was uncached alone (`OrmException`, it used to
  run over the stale `Orm`).
- `resolveMigrationTool()` refuses an `Orm` booted as an application: an enabled `OrmMigrationGuard` cached in its container,
  or an `Orm` registered and built in a parent container (`OrmException` naming the container to use). A boot that fails its
  check caches nothing, so the tool runs right after it. A test harness that booted the application `Orm` with
  `Migration.Check: 'off'` and then took the tool's runner builds `new MigrationRunner(orm)` instead; an application that
  boots first (with `'warn'`) and migrates in-process calls `new OrmMigrator(orm).migrate()`.
- `OrmMigrationGuard` is one instance per DI container (`@PerChildInstance()`), so a migration tool in a `DI.child()` gets
  its own disabled guard. Test harnesses that uncache `Orm` and `OrmMigrator` uncache `OrmMigrationGuard` with them.
- The CLI commands of `@spinajs/authn-keys`, `authn-local`, `authn-orm`, `authn-token`, `authn-totp`, `authz-orm`, `authz-rbac`,
  `scheduler`, `upload` and `users` boot the `Orm` as an application does: they refuse to run on an unmigrated database.
  Run `migrate-up` first.
- Those commands no longer resolve or inject the `Orm` for the services they use: the component that queries the database brings
  it up. `UploadStore`, `DefaultSchedulerService`, `DbDecisionAudit` and `DbScopeAttributeStore` now inject it, as the DB stores
  of authn-orm, authn-keys, authn-token, users and authz-rbac already did; `RebacModel` and `AbacModel` resolve it from the
  domain's container when their store is `DbTupleStore` or `DbPolicyStore`, which are built with `new`. Register
  `DbScopeAttributeStore` by class (under both tokens) to get the injection; one built with `new` still needs the `Orm` resolved
  first. Where a command queries models in its own body (users `rbac:*`, authz-orm `authz:*`, `scheduler:run`), it injects or
  resolves the `Orm` itself.
  - authn-local: `authn:password` and `authn:password-expire` resolve their services only when they run, so `--help` works on
    an unmigrated database; the refusal comes from running the command. The internal bases `LocalCliCommand`,
    `KeyCliCommand` and `TokenCliCommand` are removed: the commands extend `CliCommand`.
  - An app's own `TokenService`, `KeyStore`, `IdentityStore`, `MfaStore`, `PasswordAgeSource` or `PasswordCredentialStore` that
    queries models injects the `Orm` (`@Autoinject(Orm)`), or the command finds its models unbound. So does an app's RBAC store:
    a `RoleStore` the app registers, a store named in `authz.rbac.stores`, or one built in `RbacOptions`
    (`authz:check-config` used to resolve the `Orm` for any app `RoleStore`).
  - `AuthzCliCommand.touchesDb()` (`@spinajs/authz-rbac`) is removed. A subclass override without the `override` keyword is
    never called; one declared `protected override touchesDb()` no longer compiles (TS4113): delete it. An `AuthzCliCommand`
    subclass whose body queries models and relied on the default `touchesDb() === true` resolves the `Orm` itself
    (`await this.Container.resolve(Orm)` inside `command()`).
  - A command over memory or config-backed stores resolves no `Orm`. On an unmigrated database an `authz:*` command prints the
    error of the authz boot, `Authz domain "root": model "rbac" failed to init: Database is not migrated: ...`.
- `@spinajs/configuration-db-source`: an `Orm` booted with `Migration.Check` `'warn'` or `'off'` before the `configuration`
  table exists, and a migration tool's `Orm`, sync no exposed options. Restart the application after `migrate-up`.
- Two connections on one database that share `Migration.Table` now block each other: a run holds the first connection's lock
  while it waits for the second, so `migrate-up` waits `Lock.Timeout` (30 s by default) and fails. In 3.0.x such a pair
  migrated.
- `MigrationRunner.plan()` (protected) lost its `force` flag: `plan(name, connection?, quiet?)`.
- `migrate-status` creates and upgrades no tracking table any more; on a database without one, every migration reads pending.
- The protected `acquireLock()`, `releaseLock()` and `lockOwner()` of `DefaultMigrationService` moved to `TableMigrationLock`
  (`claim()`, `releaseRow()`, `lockOwner()`). A subclass that overrode them overrides `TableMigrationLock` instead and registers
  it over `MigrationLock` and `TableMigrationLock` in its driver.

## Upgrade

1. Run `npx spinajs migrate-up` (with `--env <env>` when the app runs with one) before the application starts: a release step,
   a Kubernetes `Job` or init container, or a `predeploy` script. Several replicas running it at once are safe: the run holds a
   database lock.
2. Remove `Migration.OnStartup` from `db.Connections`.
3. Seeds run with `migrate-up` for the migrations it applies; rerun them with `npx spinajs migrate-seed [--name X]`. They must
   be idempotent.
4. postgres behind PgBouncer in transaction pooling, or any pooler that does not pin a session: set `Migration.Lock.Mode: 'table'`
   before upgrading `@spinajs/orm-postgres`. Under `'auto'` the advisory lock lands on one server connection while its checks
   run on others, so the run fails with `MigrationLockLostException`, and the lock stays on that pooled server connection,
   blocking later runs. mysql multi-primary clusters (Galera / Percona XtraDB Cluster, Group Replication in multi-primary mode):
   set `Migration.Lock.Mode: 'table'` before upgrading `@spinajs/orm-mysql`; `GET_LOCK` is local to one node. Otherwise
   processes of the previous release and of this one exclude each other: the new driver locks take the lock-table row too.
5. For local development, set `db.MigrationCheck: 'warn'` to boot over pending migrations with a warning, or keep `'fail'` and
   run `migrate-up` after pulling. Under `'warn'`, a pending migration that creates a registered model's table still fails the
   boot through `db.StrictTableCheck`.
6. Tests: replace `OnStartup: true` + `DI.resolve(Orm)` + `Migrator.ready()` with `await migrateTestDatabase(container)` from
   `@spinajs/orm/testing`, called before anything else resolves the `Orm`. A harness that boots an application `Orm` and
   creates its tables by hand sets `db.MigrationCheck: 'off'`.
7. Desktop / Electron main processes that must migrate themselves call `await (await resolveMigrationTool()).migrate()`
   explicitly before resolving anything else. The Electron renderer's `Orm` boots without the check; the main process is
   checked.
8. A custom `Migration.Service` written before 3.1 ignores `status()`'s `readOnly` option, which the boot check passes, and may
   create or upgrade its own storage at every application boot. Make its `status()` honour `readOnly`.
9. Replace `DI.resolve(OrmMigrator, [{ MigrateOnStartup: false }])` (and a bare `DI.resolve(OrmMigrator)`) with
   `await resolveMigrationTool()`, or `await resolveCliMigrator()` in an `@spinajs/orm-cli` host. The old call now fails with an
   `OrmException` naming `resolveMigrationTool()`.
10. Two connections on one database that share `Migration.Table`: give each its own `Migration.Table` before upgrading.
11. A database whose schema exists but has no tracking rows (tables created by SQL scripts, or a 3.0.x app that never ran
    migrations) fails the boot with every migration pending, and a plain `migrate-up` would try to create its tables again.
    Check that the schema matches the migrations, then run `npx spinajs migrate-up --fake` once: it records every pending
    migration as applied without running `up()` or `data()` (`--connection` / `--name` narrow it). Or set
    `Migration.Check: 'off'` for that connection.

## Fixes

- `MigrationRunner.up()` handed each stretch of consecutive same-connection migrations to the service, and the service took and
  released the connection's lock around each stretch. Another run could get in between two stretches, and the `data()` seeds of
  `OrmMigrator.migrate()` (`migrate-up`) ran with no lock at all. `up()`, `down()` and `resolve()` of the runner now hold one lock per
  connection for the whole call, taken in connection-name order before anything is read, and `migrate()` holds it until the seeds
  finished. A second `migrate-up` waits for the first one's seeds.
- A run longer than `Migration.Lock.StaleAfter` had its lock-table row stolen, and two runs went on at once. The holder now refreshes
  its row every `StaleAfter / 3`, so only the row of a dead holder goes stale.
- Two runs that found one dead holder's row at the same time could both take the lock, and a run whose row had been stolen deleted
  the new holder's row when it finished. A steal now deletes the row only while it still names the dead holder and carries the
  `AcquiredAt` the steal judged, and a release only the run's own row.
- A holder's refresh that reached the database after its row went stale, but before a thief's DELETE, left both runs passing the
  lock check. The thief no longer deletes a refreshed row, and a refresh counts by the time its UPDATE returned, so the late
  holder stops before its next migration.
- `migrate-resolve` could rewrite a tracking row under a run in progress. It now waits for that run's lock. A run that crashed while
  holding the lock-table row blocks it until the row goes stale (`StaleAfter`, 10 minutes by default), as it blocks `migrate-up`.
  The timeout message names the time the row goes stale and the table to delete it from by hand.
- `migrate({ name })` with a name that is not registered took the locks and created the tracking tables before it refused the name.
  It now refuses it first, and with a known name it locks only that migration's connection.

## New behavior

- Migration runs take one lock per connection for the whole run, seeds included: the database's session lock on postgres,
  mysql and mssql (with the lock-table row as well), and the lock-table row alone on sqlite or with `Migration.Lock.Mode: 'table'`.
- The lock is checked before each migration. A run that lost it (its lock-table row went unrefreshed for longer than `StaleAfter`, or
  a refresh found the row taken by another run) stops with `MigrationLockLostException` before the next migration starts and
  records no failure for it.
- The lock row's `Owner` is `<hostname>:<pid>:<nonce>`, so two runs in one process are told apart.
- `@spinajs/orm-postgres`, `@spinajs/orm-mysql` and `@spinajs/orm-mssql` lock a migration run with the database's own session
  lock (`pg_try_advisory_lock`, `GET_LOCK`, a session-owned `sp_getapplock`) and take the lock-table row as well. A migrating
  process opens one extra database connection per connection for the run, outside the pool, named
  `spinajs-migration-lock:<connection>` (postgres `application_name`, mysql `program_name` connection attribute, mssql
  `program_name`). Its idle limit is turned off (mysql `wait_timeout`, postgres 14+ `idle_session_timeout`) and it is queried every
  `min(StaleAfter / 3, 30 s)` while held, so a long migration does not lose it to an idle timeout; a failed query stops the run
  before its next migration. A crashed process no longer blocks the next run for `StaleAfter`: its session lock is freed, and its
  marked row is removed once the next run has seen it go two heartbeats (10 s) unrefreshed, also when that run's `Lock.Timeout` is
  shorter: it waits up to 10.5 s past the timeout for that row, and against a live holder that still refreshes its row it
  fails at that holder's next refresh, up to 5 s past the timeout. A host that disappears without closing
  its connections keeps its session lock until the server's TCP keepalive gives up on the connection.

## New

- `migrate-seed` (`-n, --name`, `-c, --connection`, `MigrateSeedCommand`), `migrate-up --skip-seed` and `--dry-run` (exit `1`
  when something would run or a FAILED migration blocks the run), and `migrate-status --connection` / `--json` with an
  applied-at column and the pending list in run order.
- `OrmMigrationGuard` (`Enabled`, `check(orm)`), `PendingMigrationsException` (`pending`, `failed`), `IPendingMigration`,
  `pendingMigrationsMessage()`, `MigrationCheckMode`, `IOrmMigrationGuardOptions`, `IMigrationGuardReport`.
- `db.MigrationCheck: 'fail' | 'warn' | 'off'` (default `'fail'`) and its per-connection override
  `db.Connections[].Migration.Check`. `'warn'` logs one warning per connection and boots; `'off'` does not read the connection.
- `@spinajs/orm/testing`: `migrateTestDatabase(container?, { seed? })` resolves `{ orm, migrator, executed }`, refuses to run
  with `NODE_ENV` or `APP_ENV` production, and checks the model tables as a strict boot would. It refuses when the
  `OrmMigrationGuard` cached in its container is enabled (the `Orm` or the guard was resolved before it), with a message naming
  the remedy.
- `OrmMigrator.seed({ name?, connection? })` and `OrmMigrator.plan({ name?, connection? })`, `IOrmMigrateOptions.skipSeed`,
  `MigrationRunner.pending(name?, connection?)` (`IMigrationPlanEntry`, with `failed: true` for the blocking ones),
  `MigrationRunner.status({ readOnly?, connection? })`, `OrmMigrationService.status(units, { readOnly })`
  (`IMigrationStatusOptions`) and `compareMigrationNames()`.
- `MigrationLock`, a DI token in each driver's container: `acquire(request)` resolves with an `IMigrationLockHandle` (`holder`,
  `assertHeld()`, `release()`), `isHeld(request)` answers `status()`. `OrmDriver.resolve()` registers `TableMigrationLock`, the
  lock-table row, as the default. A driver with a native lock registers its own class over the token.
- `TableMigrationLock.acquireUnderAdvisory(request)` and `migrationLockAdvisoryMark(key)`, for a driver lock that holds an advisory
  lock and takes the lock-table row as well: its row is marked with `:advisory:` and 8 hex chars of the key's SHA-256 and refreshed
  every `MIGRATION_LOCK_ADVISORY_HEARTBEAT` (5 s), and the next holder of the same advisory key removes a row with that mark once it
  has seen it go two heartbeats unrefreshed, whatever its age. A row marked under another key keeps the `StaleAfter` rule.
- `SessionMigrationLock` and `IMigrationLockSession`, the base for a lock held by a dedicated database session, and the driver
  locks built on it: `PostgresMigrationLock`, `MySqlMigrationLock` (`mySqlLockName(key)`) and `MsSqlMigrationLock`
  (`msSqlLockResource(key)`). `PostgresOrmDriver.openDedicatedClient(applicationName?)`,
  `MySqlOrmDriver.openDedicatedConnection(programName?)` and `MsSqlOrmDriver.openDedicatedPool(appName?)` open a connection outside
  the pool. `MIGRATION_LOCK_SESSION_KEEPALIVE` (30 s) caps how long a lock session goes without a query.
- `db.Connections[].Migration.Lock.Mode: 'auto' | 'table'`. `'table'` forces the lock-table row, for PgBouncer transaction pooling
  and mysql multi-primary clusters. Any other value fails the run before it takes the lock, with an `OrmException` naming the
  key and the allowed values.
- `OrmMigrationService.acquireRunLock?()`, optional: a service that implements it is locked by the runner for the whole run and gets
  `{ locked: true, lock }` in `IMigrationRunOptions`. A custom service without it keeps locking inside its own calls.
- `MigrationRunner.withRunLock(connection, fn, name?)`, `MigrationRunner.assertRunLocksHeld()`, `IMigrationUpOptions.locked`.
- `migrationLockKey(driver, table)` (`spinajs_migration:<Database>:<Options.Schema>:<Table>`), `advisoryKeyPair(key)`,
  `MigrationLockLostException`, `IMigrationLockRequest`.

---

# Release notes — the controller scan registers what the package entry did

## Security fix

- `@spinajs/users-http`: since #386 the self-lockout and last-holder rules of deactivate, ban and delete live in
  `AccountDisableHook`, which only the package entry imported. An app that loads users-http through its config
  fragment's controller scan never registered the hook, and the hook fails open. The last privileged administrator
  could be deactivated, banned or deleted by a caller with `users:delete` but without `users:update`, and an actor
  outside `withCredentialAdmin` could disable its own account. The `Security` and `Users` controllers now import
  the hook module.

## Fixes

Each of these packages registered something only from its entry module, so an app that reaches the package through
its config fragment's controller scan lost it. The scanned controllers now import the registering module.

| Package | Registration the scan now gets |
| --- | --- |
| `@spinajs/scheduler-http` | 409 mapping for `InvalidRunState` and `SchedulePaused`, `ISchedulerRunAccepted` response schema |
| `@spinajs/configuration-http` | configuration access resource bootstrapper |
| `@spinajs/authn-http` | webhook audit sink |
| `@spinajs/authn-oidc` | logout extension and bootstrapper |
| `@spinajs/telemetry` | bootstrappers, request middleware and perf sink |

# Release notes — http: controller cache parses one file, not a TypeScript program

> Branch `perf/http-controller-cache`. Package: http (read by http-swagger).
>
> Docs: `docs/http/21-controller-cache-and-cli.md`.

## Fixes

- `DefaultControllerCache` parsed every file it reads (a controller's `.d.ts` in `getCache()`, its `.js` and each
  policy file in `getPolicyDocumentation()`) through its own `ts.createProgram()`. A program also parses the default
  lib and every `@types` package it can reach, about 110 files and 3 MB, on each call, while the extractors read one
  file's syntax tree. Each call cost 0.5 to 1 s. The files are now parsed alone with `ts.createSourceFile()`, from
  the text `ts.sys.readFile()` returns, which is what a program's compiler host reads. Parameter names, controller
  documentation, policy descriptions and the OpenAPI document are byte-identical.
- An app with `@spinajs/authn-http`, `@spinajs/authz-http` and `@spinajs/http-swagger` (28 controllers, 17 of them
  with policies), starting with an empty `__fs_controller_cache__`, as every test process does:

  | | Before | After |
  | --- | --- | --- |
  | `Controllers` registration (28 `getCache()`) | 15.8 to 26.9 s | 0.4 to 0.6 s |
  | boot, `start()` | 19.7 to 31.0 s | 3.2 s |
  | first `GET /docs/swagger.json` | 38.7 to 44.6 s | 0.3 s |

  A warm on-disk cache skipped only the `getCache()` parse; the policy documentation was parsed on every first
  swagger build.
- A controller whose file is neither `.js` nor `.d.ts` (for example `.mjs` or `.cjs`) used to yield no parameter
  names and a warning, because its program had no `allowJs`. It is now parsed like any other file.

---

# Release notes — http, http-socket, authn, authn-http, authn-oidc, telemetry, http-swagger: credential and origin headers

> Branch `feat/authn-header-hardening`, stacked on `feat/http-untrusted-headers`. Packages: http, http-socket, authn,
> authn-http, authn-oidc, telemetry, http-swagger.
>
> Docs: `docs/http/25-untrusted-headers.md` (the open questions are now decisions), `docs/http/04-route-arguments.md`,
> `docs/http/17-client-ip-and-trust-proxy.md`, `docs/http/22-header-and-cookie-helpers.md`,
> `docs/http-socket/08-principal-sources.md`, `docs/authn/12-integration-hooks.md`,
> `docs/authn/13-configuration-and-boot-checks.md`, `docs/authn-http/01-request-authentication.md`,
> `docs/authn-http/02-credential-extractors.md`, `docs/authn-oidc/01-login-flow.md`,
> `docs/authn-oidc/02-provider-configuration.md`, `docs/authn-oidc/09-security.md`,
> `docs/authn-oidc/10-programmatic-api.md`, `docs/authn-oidc/12-rp-initiated-logout.md`,
> `docs/telemetry/10-endpoint-access.md`, `docs/http-swagger/03-parameters-and-request-bodies.md`.

## New behavior

### `@spinajs/http` — strict `@Header()` options

- `@Header(key, schema, { once?, maxLength?, pattern? })` (`IHeaderArgOptions`) reads the header with
  `strictHeaderReader`. A header the client sent that is repeated (`once`), longer than `maxLength` or not matched in
  full by `pattern` throws `ValidationFailed` (400) naming the header and the rules, never the value. `maxLength` and
  `pattern` imply `once`. An absent header stays `undefined`; `required: true` still refuses it.
- The options are checked when the decorator runs: a bad `maxLength` or `pattern`, or `once: false` with either,
  throws `TypeError` when the controller loads.
- Without these options `@Header()` is unchanged: Node's folded value. The next major makes `once` the default.
- `@spinajs/http-swagger` documents `maxLength` and `pattern` (its source, when it has no flag) in the parameter's
  schema. `once` has no OpenAPI keyword.

### `@spinajs/http` — `repeatedHeader`, `SINGLETON_CREDENTIAL_HEADERS`

- `repeatedHeader(req, names)`: the first of `names`, lower-cased, that `req.rawHeaders` holds more than once.
- `SINGLETON_CREDENTIAL_HEADERS`: `['authorization', 'proxy-authorization']`.

### `@spinajs/authn-oidc` — the redirect origin

- The default `redirect_uri` and `post_logout_redirect_uri` use `authn.http.publicOrigin` when it is set, and no
  longer read `Host` or `X-Forwarded-*` then.
- A provider with `redirectUri` takes the default `post_logout_redirect_uri` from the origin of its `redirectUri`,
  never from the request; `logout.postLogoutRedirectUri` still wins.
- With `authn.http.publicOrigin` set, the first flow start (login, link, reauth) of a provider without `redirectUri`
  on another host than publicOrigin's logs a warning: the flow cookie is host-only, so the callback on publicOrigin
  arrives without it and the login fails.
- An `http` `authn.http.publicOrigin` outside development and test logs a warning on the first flow, as an `http`
  request origin does.
- Without it, the request's origin must pass `parseOrigin()`, with `Host`, `X-Forwarded-Proto` and `X-Forwarded-Host`
  at most 2048 characters each (`OIDC_ORIGIN_HEADER_MAX`); `checkedRequestOrigin(facts, trusted)` is exported.
- `OidcRequest.origin` is `string | undefined`; `OidcRpLogout.endSessionUrl(session, origin)` accepts `undefined`.
- Outside development and test, `OidcProviders` warns at boot for each provider without `redirectUri` when
  `authn.http.publicOrigin` is unset.

### `@spinajs/http-socket` — `credentialRequest(handshake, singletons?)`

- `credentialRequest()` throws `SocketException('invalid_argument')` when a header of `singletons` (default
  `SINGLETON_CREDENTIAL_HEADERS`) was sent more than once. `AuthnCredentialSource` passes those plus
  `authn.token.headerName`.
- A handshake without `rawHeaders` (a custom handshake builder) fails closed: a singleton whose `headers` value is
  not a single string, or that appears under two spellings, counts as sent more than once.

### `@spinajs/authn` — `CredentialExtractor` contract

- The contract now says that a header sent on several lines reaches an extractor joined with `, `, and that the
  transports refuse a repeated `Authorization`, `Proxy-Authorization` or `authn.token.headerName` header first.

## Fixes

- A repeated singleton credential header is refused centrally, before any extractor or strategy runs:
  `@spinajs/authn-http` answers 400 with a `CodedHttpException` (`{ code: 'E_REPEATED_CREDENTIAL_HEADER', message:
  'the <name> header was sent more than once' }` as JSON, no stack, whatever `Accept` says; the http error handler
  still logs it at error level), and `@spinajs/http-socket` refuses the handshake with
  `invalid_argument` and the same message (revalidation answers `'invalid'`). Both name a malformed request, which a
  retry cannot fix, and say nothing about the credential. Before, a repeated `Authorization` whose value was not a
  prefixed token gave no credential, so `x-api-key` on the same request still authenticated. A request whose active
  session reads no credential header is not refused. `Signature`, `Signature-Input` and every other header are
  still joined, as RFC 9421 §2.1 signs them.
- `@spinajs/http`: an `X-Forwarded-For` entry with a zone id (`fe80::1%eth0`) is no address and stops the walk, and
  a trust entry with one fails the boot. The zone id Node appends to a link-local socket address is dropped instead,
  since the kernel chose it: the peer is `fe80::1`, a client address that matches `linklocal`. A zone id never
  reaches `realIp`, `ClientIp`, the socket client address or a throttle key.
- `@spinajs/telemetry`: `TelemetryTokenPolicy` reads `x-metrics-token` and `Authorization` with `strictHeader`: sent
  once and at most 4096 characters, else the header counts as absent. Before, a repeated `Authorization` was read as
  its first copy.
- `@spinajs/authn-oidc`: a `Host` (or trusted `X-Forwarded-Host`) that is no origin answers 400
  `{ error: { code: 'E_OIDC_ORIGIN' } }` on the flow-start routes (login, link, reauth) of a provider without
  `redirectUri`, instead of a redirect URI built from it. The logout extension bounds the headers it reads and leaves
  out `post_logout_redirect_uri` for such a request.

## Migration

Well-formed requests are answered as before, except where `authn.http.publicOrigin` or a provider `redirectUri`
is set (the OIDC rows) and for a link-local socket peer. These requests are answered differently:

| Request | Before | After |
| --- | --- | --- |
| HTTP, no active session, `Authorization` sent twice | a prefixed token failed (no principal); any other value gave no credential, and `x-api-key` was tried | 400 `{ code: 'E_REPEATED_CREDENTIAL_HEADER', message }` |
| HTTP, no active session, `Proxy-Authorization` or the `authn.token.headerName` header sent twice | not read, or no principal | 400 `{ code: 'E_REPEATED_CREDENTIAL_HEADER', message }` |
| telemetry endpoint under `TelemetryTokenPolicy`, `Authorization` or `x-metrics-token` sent twice, or over 4096 characters | the first `Authorization`, or the joined `x-metrics-token`, was compared | the header counts as absent: 403 unless the other one carries the token |
| socket handshake with `Authorization` sent twice | a prefixed token: `unauthenticated`; any other bearer: the next source, or `UNATTENDED` | `invalid_argument`, `the authorization header was sent more than once` |
| socket handshake with `Proxy-Authorization` or the `authn.token.headerName` header sent twice | joined, no principal from authn | `invalid_argument` |
| socket handshake from a custom builder without `rawHeaders`, a singleton credential header an array or under two spellings | not checked | `invalid_argument` |
| `X-Forwarded-For` entry with a zone id, through a trusted proxy | the zone id was `realIp`, `ClientIp` and the throttle key | the walk stops before it |
| link-local socket peer (`remoteAddress` `fe80::1%eth0`) | `realIp`, `ClientIp`, the socket client address and the throttle keys were `fe80::1%eth0` | `fe80::1`; `linklocal` and `fe80::/10` trust still match it |
| `http.trustProxy` or `authn.http.trustProxy` entry with a zone id | accepted | boot fails with `InvalidOption` naming the key |
| OIDC flow start, provider without `redirectUri`, `Host` or trusted `X-Forwarded-Host` that is no origin (`a/b`, `u@h`, `h:99999`, empty, over 2048 characters) | 302 to the IdP with a `redirect_uri` built from it | 400 `E_OIDC_ORIGIN`, no flow cookie |
| OIDC flow start or RP logout with `authn.http.publicOrigin` set | origin from `Host` or `X-Forwarded-Host` | origin from `authn.http.publicOrigin`: register `<publicOrigin>/auth/oidc/<name>/callback` at the IdP, or set the provider's `redirectUri` |
| OIDC login started on another host than `authn.http.publicOrigin`'s (provider without `redirectUri`) | the callback was on the host the login started on, which had the flow cookie | the callback is on publicOrigin, where the host-only flow cookie is missing, so the login fails; a warning is logged once. Serve the app on publicOrigin only, have a trusted proxy send `X-Forwarded-Host`, or set the provider's `redirectUri` |
| RP logout, provider with `redirectUri` and no `logout.postLogoutRedirectUri` | `post_logout_redirect_uri` on `Host` | `/` on the origin of `redirectUri`: register it at the IdP |
| RP logout with a `Host` that is no origin | `post_logout_redirect_uri` on it | no `post_logout_redirect_uri`; the provider still ends its session |

```ts
// Before: a programmatic OidcLogin caller passed Host as the origin
await login.begin('corp', { origin: `https://${req.get('host')}`, cookies: {}, query: req.query, navigation: true, ctx });

// After: pass a fixed origin or a checked one; undefined answers 400 E_OIDC_ORIGIN for a provider without redirectUri
await login.begin('corp', { origin: checkedRequestOrigin(facts, trusted), cookies: {}, query: req.query, navigation: true, ctx });
```

```ts
// Before: a schema bounded the joined value of a repeated header
public tenant(@Header('x-tenant', { type: 'string', maxLength: 32 }) tenant?: string) {}

// After: refuse a repeat too
public tenant(@Header('x-tenant', null, { maxLength: 32, pattern: /^[a-z0-9-]{1,32}$/ }) tenant?: string) {}
```

---

# Release notes — http, http-socket, scheduler-http: untrusted request headers

> Branch `feat/http-untrusted-headers`, stacked on `feat/http-coded-error-inline-file`. Packages: http, http-socket,
> scheduler-http.
>
> Docs: `docs/http/25-untrusted-headers.md` (new), `docs/http/22-header-and-cookie-helpers.md`,
> `docs/http/10-responses.md`, `docs/http/12-data-transformers.md`, `docs/http/16-cors.md`,
> `docs/http/04-route-arguments.md`, `docs/http/README.md`, `docs/http-socket/08-principal-sources.md`.

## New behavior

### `@spinajs/http` — `strictHeader`

- `strictHeader(req, name, { maxLength, pattern? })` returns the value of request header `name` (any case) only when
  the client sent it exactly once, it is at most `maxLength` long and, with `pattern`, the pattern matches all of it;
  otherwise `undefined`. A repeat is counted in `req.rawHeaders`, so it is refused whether Node joined the copies with
  `, ` or kept only the first (`Authorization`, `Host`, `Content-Type`). A value the app itself put in `req.headers`
  is read as it is, unless the client sent that header more than once. Exported with `StrictHeaderOptions` and `HeaderSource`.
- `maxLength` must be a non-negative integer. `pattern` must start with `^`, end with `$` and have no `g`, `y` or `m`
  flag; anything else throws `TypeError`. Keep patterns free of nested or overlapping quantifiers: `maxLength` bounds
  the input, not the time a backtracking pattern takes.

### Request header audit

- `docs/http/25-untrusted-headers.md` lists the 65 places in `packages/*/src` that read a request header, with the
  use, the risk and the status: 7 fixed (below), 56 safe with the code that makes them so, 2 left open. It also
  records what Node's parser refuses before any framework code runs, and 5 open questions that need a design decision
  (Host in OIDC redirect URIs, the first `X-Forwarded-Proto`/`-Host` value, repeats in `@Header()`, IPv6 zone ids in
  `X-Forwarded-For`, a repeated bot token). `feat/authn-header-hardening` above decides all five.

### `@spinajs/http-socket` — `ISocketHandshake.rawHeaders`

- `ISocketHandshake.rawHeaders?: readonly string[]`, filled by `toHandshake()` from the handshake request.
  `credentialRequest()` joins a header the client sent twice from it, as `@spinajs/authn-http` does; a value a
  subclass put in `handshake.headers` in place of the received one is kept.

## Fixes

- `FileResponse` rewrites a long suffix range only in its exact forms: `Range` sent once, at most 64 characters, and
  exactly `bytes=-` (dropped, whole file) or `bytes=-N` with `N` of 1 to 15 digits (`bytes=0-` when `N` is at least
  the size). Every other `Range` reaches `send` as the client sent it, so range-parser is the only judge. The old
  pattern took spaces and Unicode spaces anywhere and any number of digits.
- `@Header('X-Signature')` reads the header: the key is looked up in lower case, as Node stores header names. A key
  with an upper-case letter read `undefined`.
- `x-data-transform` and `x-error-transform` name a transformer only when sent once and at most 256 characters long.
  The 400 for an unknown transformer repeats the name only when it is an RFC 9110 token.
- The CORS preflight echo of `Access-Control-Request-Headers` keeps only entries that are RFC 9110 field names.
- `@spinajs/scheduler-http`: `Last-Event-ID` is at most 15 digits. A longer id lost precision in `Number()` and
  resumed the stream at a wrong position, or from the start.
- `@spinajs/http-socket`: a header the client sent twice reaches the authn extractors joined from `rawHeaders`, as
  over http; `handshake.headers` keeps only the first copy. A repeated `Authorization` is refused outright: see
  `feat/authn-header-hardening` above.

## Migration

Valid input is answered as before. These requests are answered differently (all are malformed input except the `@Header('X-Mixed-Case')` row, which is a code fix):

| Request | Before | After |
| --- | --- | --- |
| `FileResponse` with `Range: bytes= -1000`, `bytes=-\t1000`, `bytes=\u00a0-1000` on a smaller file | 206, whole file | 416, as range-parser answers |
| `FileResponse` with `Range: bytes= -` | 200, whole file | 416 |
| `FileResponse` with `Range: bytes=-` and 16 or more digits, at least the file size | 206, whole file | 416 |
| `x-data-transform` / `x-error-transform` sent twice or longer than 256 characters | 400 `invalid data transformer <value>` | 400 `invalid data transformer` |
| an unknown transformer name that is not a token (`a <b>`) | 400 naming it | 400 `invalid data transformer` |
| CORS preflight asking for a header that is not a field name (`x a`, `<b>`) | echoed | dropped from `Access-Control-Allow-Headers` |
| `@Header('X-Mixed-Case')` | `undefined` | the header's value |
| `Last-Event-ID` of 16 or more digits (scheduler-http) | stream from a rounded position | 400 |
| socket handshake with `Authorization` sent twice | first copy authenticated | refused with `invalid_argument` (`feat/authn-header-hardening` above) |

```ts
// Before: a mixed-case key never matched, the argument was undefined
public sign(@Header('X-Signature') signature?: string) {}

// After: the same declaration reads x-signature; drop any workaround that read req.headers['x-signature'] by hand
public sign(@Header('X-Signature') signature?: string) {}
```

---

# Release notes — exceptions, http, upload: coded HTTP errors; inline file responses with byte ranges

> Branch `feat/http-coded-error-inline-file`. Packages: exceptions, http, upload.
>
> Docs: `docs/exceptions/README.md`, `docs/exceptions/01-exception-classes.md`, `docs/exceptions/02-domain-exceptions.md`,
> `docs/exceptions/03-http-error-mapping.md`, `docs/http/10-responses.md`, `docs/http/11-error-handling.md`,
> `docs/http/README.md`, `docs/upload/01-protocol.md`, `docs/upload/05-service-and-hooks.md`.

## New behavior

### `@spinajs/exceptions` — `CodedHttpException`

- `new CodedHttpException<TCode extends string = string, TDetails = unknown>(status, code, message?, details?, inner?)`:
  a refusal with its own status and a stable code. A status that is not an integer from 400 to 599 throws
  `UnexpectedServerError`, which answers 500. `message` defaults to the code; `inner` is kept as `inner` and `cause`
  and never sent. `details` must survive `JSON.stringify`.
- `CodedErrorBody<TCode, TDetails>` is the body type, `{ code, message, details? }`.
- It lives in `@spinajs/exceptions` so a package with no HTTP layer can throw it. `@spinajs/http` re-exports the class
  and the type: `import { CodedHttpException } from '@spinajs/http'` gives the same class.

### `@spinajs/http` — `CodedHttpExceptionResponse`

- Mapped to `CodedHttpException`; answers `{ code, message }`, plus `details` when given, with the exception's status
  (`IResponseOptions.StatusCode` wins when given). Always JSON (no `Accept` negotiation, no `x-error-transform`), never
  a stack, in every environment.
- A subclass narrows the code union and inherits the mapping: `class ApiException extends CodedHttpException<ApiErrorCode> {}`.
  An `@OnError` handler at route or controller level may return the exception (answered through the error map) or
  `new CodedHttpExceptionResponse(exception)`.

### `@spinajs/http` — inline `FileResponse`

- `IFileResponseOptions.disposition`: `'attachment'` (default) or `'inline'`. Inline adds
  `X-Content-Type-Options: nosniff`; without a `filename` it sends a bare `Content-Disposition: inline`.
- `IFileResponseOptions.headers`: headers of the file answer only (200, 206, 304, HEAD), such as `Cache-Control` or
  `Content-Security-Policy`. They are set through `res.sendFile`'s `headers` option, after the file is found. Before
  any error answer the headers go back to what they were before the file: the file headers are removed, and a value
  they replaced (a middleware's `Cache-Control`, helmet's CSP) comes back. `IResponseOptions.Headers` still go on
  every answer.
- `IFileResponseOptions.filename` is optional: it defaults to the last segment of `path` (`ZipResponse`: with `.zip`).
- `ZipResponse` takes `Omit<IFileResponseOptions, 'disposition' | 'headers'>`: it is always an attachment and keeps
  its own failure handling.
- Content type: `mimeType` when given, else from the file extension.
- Single byte ranges (206), `ETag` / `Last-Modified`, `If-None-Match` / `If-Modified-Since` (304), `If-Range`,
  `If-Match` / `If-Unmodified-Since` (412), unsatisfiable or malformed `bytes=` ranges (416 with `bytes */<size>`)
  and HEAD come from Express 5's `res.sendFile` (`send` 1.2). `If-Range` matches the weak `ETag` too. The table is
  in `docs/http/10-responses.md#file-responses`.

### `@spinajs/upload` — `UploadError` is a `CodedHttpException`

- `UploadError` extends `CodedHttpException<UploadErrorCode, UploadErrorDetails>`. Its constructor, `code`, `status`
  and `details` are the same, and `UploadController` answers exactly as before. Empty `details` stay readable as `{}`
  but are not an enumerable field, so no answer carries `details: {}`.
- An `UploadError` thrown outside `UploadController`, for example from an app route that calls `UploadService`, is
  answered by the error map with its own status and `{ code, message, details? }`, the body `UploadController`
  sends. `answeredAsServerError()` is `false` for it.
- `@spinajs/upload` still has no dependency on `@spinajs/http`.

## Fixes

- `FileResponse` answers 416 and 412 itself. Both reached the error handler as an unmapped error and answered 500,
  with the error's fields and, outside production, its stack.
- `FileResponse` answers a suffix range longer than the file (`bytes=-N`, `N` at least the size) with 206 and the
  whole file, as RFC 9110 §14.1.2 says, and `bytes=-` with 200 and the whole file. `send` answered both 416.
- A file that disappears between the existence check and the send, or a `path` that is a directory, answers
  `ResourceNotFound` (404) instead of 500, and no longer carries `Content-Disposition` or `Content-Type` from the file.
- Any other failure of `send` before the body, such as a read error (`EACCES`, `EMFILE`), answers `IOFail` (500). The
  body no longer carries the fs error's `path`, `syscall` and `errno`, in production too.
- A client that hangs up during a `FileResponse` no longer reaches the error handler. A read error after the headers
  went out closes the connection and logs a warning on the `http` logger, instead of trying to answer a second time.
- `ZipResponse` without a `filename` sends `<name>.zip`, not `undefined`.

## Migration

- `IFileResponseOptions.filename` is optional (`filename?: string`). A `FileResponse` or `ZipResponse` subclass that
  reads `this.Options.filename` as a `string` no longer compiles under `strictNullChecks`. Default it where it is read:

  ```ts
  // Before
  const name: string = this.Options.filename;
  // After
  const name: string = this.Options.filename ?? basename(this.Options.path);
  ```

- An `UploadError` that escapes to the error map, from a route outside `UploadController`, answers its own status
  (`404 upload.not_found`, `409 upload.parts_missing`, ...) instead of 500. A class-level `@OnError(Error, ...)` still
  receives `UploadError`s, but `answeredAsServerError(err)` is now `false` for them: a handler guarded by it lets them
  pass to `UploadController`'s handler instead of answering 500. An `UploadError` that escapes `UploadController` answers
  its own status as JSON only, with no `Accept` negotiation and no `x-error-transform`.
- `FileResponse` keeps `attachment` as its default and sets the same headers on a successful answer.
  `Content-Disposition` and an explicit `Content-Type` are now set when `send` has found the file, so an error answer
  no longer has them.

---

# Release notes — upload: resumable verified uploads; fs write options, digest and limit streams; raw request bodies

> Branch `feat/upload`. Packages: upload (new), fs, fs-s3, fs-ftp, fs-onedrive, exceptions, http, http-swagger, authz-fs.
>
> Docs: `docs/upload/README.md`, `docs/authz-fs/03-file-acl.md`, `docs/exceptions/01-exception-classes.md`,
> `docs/exceptions/03-http-error-mapping.md`, `docs/exceptions/README.md`,
> `docs/fs-ftp/03-extending-the-ftp-provider.md`, `docs/fs-s3/01-s3-file-provider.md`,
> `docs/fs-s3/03-object-metadata.md`, `docs/fs-s3/05-custom-s3-provider.md`, `docs/fs-s3/README.md`,
> `docs/fs/02-file-operations.md`, `docs/fs/03-local-provider.md`, `docs/fs/06-custom-providers.md`,
> `docs/fs/07-middlewares.md`, `docs/fs/09-file-hashing.md`, `docs/fs/12-streams.md`, `docs/fs/README.md`,
> `docs/http-swagger/03-parameters-and-request-bodies.md`, `docs/http-swagger/05-policies-and-access.md`,
> `docs/http-swagger/07-openapi-builder.md`, `docs/http-swagger/README.md`, `docs/http/04-route-arguments.md`,
> `docs/http/10-responses.md`, `docs/http/11-error-handling.md`, `docs/http/24-raw-body-and-digests.md`,
> `docs/http/README.md`, `docs/upload/01-protocol.md`, `docs/upload/02-configuration.md`,
> `docs/upload/03-integrity.md`, `docs/upload/04-extending-the-controller.md`, `docs/upload/05-service-and-hooks.md`,
> `docs/upload/06-limits.md`, `docs/upload/07-storage-providers.md`,
> `docs/upload/08-content-checks-and-detectors.md`, `docs/upload/09-events.md`, `docs/upload/10-logging.md`,
> `docs/upload/11-sweeper.md`, `docs/upload/12-database.md`, `packages/upload/README.md`.

## BREAKING CHANGES

### `@spinajs/fs` — the `doWriteStream` hook takes normalised options

- A provider's protected hook is now `doWriteStream(path, readStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions)`.
  The base class normalises the public arguments: no source stream is `undefined`, an encoding string becomes
  `{ encoding }`, and `options` is always an object. Third-party providers must change their override:

  ```ts
  // Before
  protected async doWriteStream(path: string, rStream?: BufferEncoding | NodeJS.ReadableStream, encoding?: BufferEncoding) {}
  // After
  protected async doWriteStream(path: string, rStream: NodeJS.ReadableStream | undefined, options: IWriteStreamOptions) {}
  ```

- **A provider must honour `options.exclusive` or refuse it.** An exclusive write never overwrites: it fails with
  `ResourceDuplicated` when the key exists. A provider that cannot create a key only if it is absent throws
  `MethodNotImplemented` for `exclusive: true`; it never ignores the flag. `fsFTP` and `fsOneDrive` refuse every
  `writeStream()` as before.
- **`FsMiddleware` sees new `ctx.args` for `writeStream`:** `[readStream | undefined, options]`, with `options` an
  `IWriteStreamOptions` object (a copy: editing it never edits the caller's object). Before, the args were the raw
  `(readStream | encoding, encoding)` pair.
- **The union-typed overload is gone.** `writeStream(path, readStreamOrEncoding, encoding?)` no longer compiles; call
  `writeStream(path, options?)` or `writeStream(path, readStream, options?)`. `options` may still be a
  `BufferEncoding` string. The static `fs.writeStream(uri, …)` changed the same way.

### `@spinajs/fs-s3` — `hash()` computes, `rm()` removes a prefix

- **`hash(path, algo?)` no longer throws for an object without stored `hash` metadata, or for an algorithm.** For
  `sha256` it returns the stored `hash` metadata, trusted as stored, and streams the object through `DigestStream` when
  there is none. Any other algorithm Node supports always streams the object (a full `GetObject`). An unknown
  algorithm throws `InvalidArgument`.
- **`rm(path)` also deletes every key under `path/`** (`ListObjectsV2`, then `DeleteObjects` in batches of 1000), as
  `fsNative` removes a directory with its contents. `rm('a')` on a key `a` that has `a/b` next to it now removes both.
  A path that does not exist still succeeds. A failed batch throws `IOFail` naming the keys. S3 errors from `DeleteObject` and `ListObjectsV2` are wrapped in
  `IOFail` too, with the original kept as the inner error.
- **`rm('')` throws `InvalidArgument`.** It used to go out as `DeleteBucket`.
- **`move()` and `rename()` delete the exact source key**, never the keys under it.
- **`@spinajs/authz-fs` drops the `fs_acl` rows of a prefix `rm`.** A path with entries under it, with or without a key
  of its name, loses the rows at it and under it, as a directory does. `move` and `rename` of such a key keep them.

### `@spinajs/http` — `LimitExceeded` answers 413 everywhere

- `EntityTooLarge` is now mapped from `LimitExceeded` (`@spinajs/exceptions`) too. Any `LimitExceeded` an action lets
  through answers `413` instead of `500`, on every route.

## New behavior

### `@spinajs/upload` (new package)

- Resumable, verified chunked uploads: sessions, numbered parts with a SHA-256 each (`Content-Digest`), resume from the
  stored parts, assembly with re-verification of every part and of the whole file, content type checks with
  app-registered `ContentDetector`s, limits, twelve queue events (final ones at least once), and a sweeper.
- Three tables (`upload_sessions`, `upload_parts`, `upload_blobs`) on the connection alias `upload` (default
  `'default'`), migration `Upload_2026_10_23_00_00_00`. Run it before the app serves: the models are registered on import.
- **`@spinajs/upload/http`:** the abstract `UploadController`. Subclass it with your own `@BasePath` and `authorize()`;
  the package mounts no route. Needs `@spinajs/http` and `@spinajs/validation` (optional peers).
- **`@spinajs/upload/scheduler`:** the `upload.sweep` schedule (`runOn: 'leader'`). Needs `@spinajs/scheduler`
  (optional peer). Without it, run `npx spinajs upload:sweep` from cron.
- Parts up to 5 GiB: the `part_size` column is `bigint`.
- Every duration must be above zero: `upload.limits.sessionTtl`, `upload.assembly.staleAfter` and `upload.sweeper.every`
  (`upload.sweeper.retainFinished` may be `0`). `upload.detect.headBytes` accepts 1 to 65536. The package exports
  `POSITIVE_DURATION_PATTERN` and `parsePositiveDuration`; `parseDuration` and `parsePositiveDuration` throw
  `InvalidOption`, not `InvalidArgument`.
- Server-side misconfiguration (a `..` segment in `fileDir`, a zero duration from `limitsFor`, a missing provider) answers
  `500 { "code": "upload.internal", "message": "Internal error" }` (`UPLOAD_INTERNAL_ERROR`), never a 400. An app's
  `http.errors.handlers` do not see the 500s of upload routes; a mapped error such as `ResourceDuplicated` keeps its own body.
- The open-session cap per owner retries its transaction once on a lock or serialization conflict (MySQL 1213 and 1205,
  SQLSTATE 40001 and 40P01). The MySQL path is tested with stubs only.
- `UploadController.ownerOf` returns `null` by default: sessions are unscoped and the per-owner cap does not apply. A
  multi-user app must override it and throw when the request has no principal.
- The sweep task does not retry: a failed run is recorded and the next run retries the items. After
  `upload.sweeper.retainFinished` the purge deletes failed, aborted and expired sessions with their rows; completed
  sessions keep their row and file.
- Requires Node `>=20.19`.

### `@spinajs/fs`

- `writeStream(path, options?)` / `writeStream(path, readStream, options?)` with
  `IWriteStreamOptions { encoding?, exclusive?, contentType?, metadata? }`.
  - `fsNative`: `exclusive` opens with `wx` and creates missing parent directories; an existing file rejects the
    `writeStream()` promise with `ResourceDuplicated`. `contentType` and `metadata` are ignored.
  - `fsNative` exclusive write that fails after `open('wx')` closes the handle, removes the half-written file and throws `IOFail`.
- `DigestStream(algorithm = 'sha256')` and `ByteLimitStream(maxBytes)`: pass-through streams that hash, or fail with
  `LimitExceeded` past a byte limit.

### `@spinajs/fs-s3`

- `writeStream()` maps `contentType` to `ContentType`, `metadata` to `Metadata` (keys come back lower-cased; S3's 2 KB
  limit applies) and `exclusive` to `IfNoneMatch: '*'`. A refused exclusive write fails the returned stream with
  `ResourceDuplicated` in an `'error'` event, possibly after `'finish'`: wait for `'close'` or `'error'`.
- A refused `CompleteMultipartUpload` aborts the multipart upload, so its parts are not left stored.
- **Exclusive writes are only as atomic as the backend.** AWS S3 enforces `If-None-Match` between concurrent writes.
  A backend that ignores it, or does not enforce it between concurrent multipart uploads (LocalStack 3.8.1), lets two
  exclusive writes of one key both succeed.
- Tests run against `localstack/localstack:3.8.1` (`packages/fs-s3/test/docker-compose.yml`); newer images need an auth
  token. `FS_S3_LOCALSTACK=required` fails the suites instead of skipping them when LocalStack is down.

### `@spinajs/exceptions`

- `LimitExceeded`: a stream or input went over a configured size limit.

### `@spinajs/http`

- `@RequestStream({ maxBytes? })`: the raw request body as a stream, capped at `maxBytes` (413 after the rest of the
  body was read off). A body that a parser took (JSON, urlencoded, XML) answers the new **415**
  (`UnsupportedMediaTypeException`, `UnsupportedMediaType` response, `HTTP_STATUS_CODE.UNSUPPORTED_MEDIA_TYPE`).
- `@ContentDigest({ required?, algorithms? })` and `parseContentDigest(header)`: RFC 9530 `Content-Digest` as
  `Map<algorithm, Buffer>`. A repeated key is refused, and upper-case keys are accepted, unlike RFC 8941.
- `limitRequestStream(req, maxBytes)`, the stream behind `@RequestStream({ maxBytes })`. An error on its returned stream that no reader has
  observed yet (a client abort before the action reads) no longer crashes the process; a late reader still gets the error.
- `answeredAsServerError(err)`: new public export, `true` when the error middleware answers `err` as a generic 500.
  Use it to tell a mapped error from an unexpected one in custom error handling.

### `@spinajs/http-swagger`

- `registerOpenApiParamType(type, describe)` documents a custom route-arg type. A registered body is the whole request
  body: a route that also takes another body argument fails the build. `@RequestStream()` is documented as an
  `application/octet-stream` body and `@ContentDigest()` as a `content-digest` header.

## Upgrade notes

- Install and upgrade `@spinajs/upload` with `@spinajs/http`, `@spinajs/scheduler` and `@spinajs/validation`: it pins them to
  its own version exactly.
- Run the app with `APP_ENV` or `NODE_ENV` set to `production`; otherwise mapped error responses carry the stack.
- Multi-user apps: override `UploadController.ownerOf` before serving users (see above).
- Exclusive multipart writes on LocalStack are not atomic under concurrency; this is accepted and documented.
- Third-party `fs` providers: change `doWriteStream` to the new signature, and implement or refuse `exclusive`.
- `FsMiddleware`s that read `ctx.args` of `writeStream`: read `ctx.args[1]` as an options object.
- Code that relied on `fsS3.hash()` throwing for objects without metadata, or on `fsS3.rm()` leaving keys under the
  path, must change.
- Apps that answer their own `LimitExceeded` must catch it in the route or map it with `@HandleException`.

## Dependencies

- `@spinajs/upload` depends on `file-type ^20.5.0` and `mime-types ^3.0.2`.

---

# Release notes — authn/authz hardening: validated inputs, default-deny CSRF, bot checks, rate limits

> Features HARD-VAL0 to HARD-VAL6, HARD-CSRF, HARD-BOT and HARD-RL. Packages: http, http-bot, validation, authn,
> authn-http, authn-oidc, authn-local, authn-keys, authn-session, authn-token, authn-totp, authn-webauthn, authn-testing,
> authz, authz-http, authz-http-admin, authz-rbac, authz-rebac, authz-queue, util, eslint-plugin-authz.
>
> Docs: `docs/http/11-error-handling.md`, `docs/http/04-route-arguments.md`, `docs/http/01-http-server.md`,
> `docs/http/18-throttling.md`, `docs/http/23-bot-check.md`, `docs/http/23-csrf-guard.md`, `docs/http-bot/README.md`,
> `docs/validation/02-validator-options.md`, `docs/validation/08-customizing-the-validator.md`,
> `docs/authn/05-throttling.md`, `docs/authn/15-input-field-schemas.md`, `docs/authn-orm/01-throttle.md`,
> `docs/authn-http/04-csrf-origin-guard.md`, `docs/authn-http/06-route-arguments.md`, `docs/authn-http/07-route-groups.md`,
> `docs/authn-http/21-verification-routes.md`, `docs/authn-http/22-registration-route.md`, `docs/authn-http/23-bot-checks.md`,
> `docs/authn-http/24-input-validation.md`, `docs/authn-oidc/04-claims-mapping.md`, `docs/authn-oidc/09-security.md`,
> `docs/authn-oidc/11-backchannel-logout.md`, `docs/authn-session/07-session-cookie.md`, `docs/authn-webauthn/01-setup.md`,
> `docs/authn-webauthn/02-passkey-login.md`, `docs/authz/16-input-field-schemas.md`, `docs/authz-http/04-principal-sources.md`,
> `docs/authz-http/07-client-access-api.md`, `docs/authz-http/09-explain.md`, `docs/authz-http-admin/01-admin-routes.md`,
> `docs/authz-http-admin/02-command-batches.md`, `docs/authz-http-admin/06-openapi-documentation.md`,
> `docs/authz-http-admin/07-custom-admin-routes.md`, `docs/authz-queue/04-queue-change-bus.md`,
> `docs/authz-rbac/04-assigning-roles.md`, `docs/authz-rebac/03-tuple-stores.md`, `docs/eslint-plugin-authz/05-no-raw-request.md`.

## BREAKING CHANGES

### Every `@spinajs/http` app — default-deny CSRF guard

- **Every unsafe request a browser sends is CSRF-checked.** A `POST`, `PUT`, `PATCH` or `DELETE` that carries `Origin`
  or `Sec-Fetch-Site` must come from the app's own origin or one in `http.csrf.allowedOrigins`, on every route, with or
  without a session cookie; otherwise 403 `{ error: { code: 'E_CSRF_ORIGIN' } }`. Before, a request without the session
  cookie was checked only on the listed credential routes. Requests that send neither header nor an ambient cookie
  (servers, CLIs) still pass.
  - A browser app on another origin that posts to the API, also with a bearer token, must be listed in
    `http.csrf.allowedOrigins` (listing it in `http.cors.origins` is not enough).
  - The guard is registered by `@spinajs/http` itself and is on in apps without `@spinajs/authn-http` too. Turn it off
    with `http.csrf.enabled: false`.
- **Boot check for `SameSite=None`.** Outside development and test, the boot fails when `authn.session.cookie.sameSite`
  resolves to `none` and the guard is off or `http.csrf.allowedOrigins` is empty.

### `@spinajs/validation` — `authn.*` and `authz.*` schemas are validated without type coercion

- A schema whose `$id` starts with `authn.` or `authz.` no longer coerces types: `{ "login": 123 }` fails a string field.
  Every authn and authz DTO below uses these ids. Set `validation.strict.idPrefixes: []` to keep coercion everywhere.
- `validation.strict` is now an object (`{ idPrefixes, ajvStrict? }`). A boolean or `'log'` there is still read as Ajv's
  own strict mode; to set both, move Ajv's value to `validation.strict.ajvStrict`.

### `@spinajs/authn-http` — closed DTOs, body validated before fresh authentication

- Every route takes its body as a closed DTO validated without coercion. A field the route does not take is refused:
  400 `invalid_field` on most routes, the route's own answer on the credential routes (401 login failure body), the MFA
  challenge (202) and token revocation (200 `{}`, revoking nothing). A login, code or secret that is a number no longer
  reaches a strategy as a string. `POST /user/keys` with a `scope` still answers `invalid_scope`.
- **The body is checked before fresh authentication**, the key, token and passkey state checks and the credential admin
  guard: a stale session sending a malformed body gets the 400 of that field instead of `fresh_auth_required`, and
  spends no re-authentication. A `reauthPassword` (or role switch or impersonation `password`) that is no string answers
  the login failure body instead of counting as none.
- Stricter fields: the registration `email` uses the `email` format; **`expiresAt` must be an RFC 3339 date-time with
  seconds**; an impersonation `target.type` is at most 64 characters; a session handle in
  `DELETE /user/sessions/:handle` at most 128 (longer answers 404); a passkey `response` must carry `id`, `type` and
  `response`.
- `AUTHN_HTTP_SCHEMAS` keeps answer and error schemas only; the 3.0.2 request body schemas (`AuthnLoginBody`,
  `AuthnKeyRegisterBody`, `AuthnReauthBody`, ...) are gone, and the OpenAPI document shows the DTO schemas inline as
  request bodies. Handlers carry no `@body` tags.
- Controller action signatures changed (route arguments instead of `@Req()`); subclasses calling the actions directly
  pass the new arguments. Only `POST /auth/logout` keeps `@Req()`, because `AuthnLogoutExtension` takes the request.

### `@spinajs/authn-oidc` — validated route inputs

- `:provider` must match `^[A-Za-z0-9_-]{1,64}$`; the begin, reauth and unlink queries refuse unknown keys; the callback
  query caps `code`, `state`, `iss`, `error` and `bounce` at 4096 characters and still allows other keys (IdPs append
  their own); `returnTo` is capped at 1024, `subject` at 255 and the back-channel `logout_token` at 16384. Invalid input
  answers as the login failure does (303 to the failure page for a navigation, otherwise 401, flow cookie cleared); the
  back-channel route answers 400 `invalid_request`.
- `OidcController` action signatures changed (decorated arguments instead of `@Req()`); subclasses that call the actions
  directly must pass the new arguments.

### `@spinajs/authz-http` — explain and checks answers

- A `permission` of `GET /authz/explain` that does not match the name pattern now answers the standard validation 400
  (`{ parameter, details, message }`) instead of an `InvalidArgument` body. The status is unchanged.
- A `POST /user/access/checks` entry over a cap (`object.type` 64, `object.id` 160, `permission` 256, `context.field`
  128) is answered `false` with `invalid_request`, as any malformed entry; a list of more than 100 entries is refused.
- `AccessController.summary` and `events` take `@CurrentPrincipal()` and `@AccessDomain()` instead of `@Req()`;
  subclasses calling them directly pass the new arguments.

### `@spinajs/authz-http-admin` — malformed input is refused before `AuthzAdmin`

Every admin route takes its inputs through DTOs with closed `authz.*` schemas, validated without type coercion. **The
answer moves from `{ results }` with `invalid_command` to `{ error: { code, message, field } }`:**

- a query string that breaks its DTO (an unknown key, `limit` over 500, `reason` over 512 characters, `idempotencyKey`
  over 128): `400 invalid_query`;
- a body or path parameter that breaks its schema (an unknown key, also `kind`, a string for a boolean, an id over
  160 characters, a role over 128, **an expiry that is not a date-time with seconds**, an empty role): `400 invalid_request`;
- a `POST /authz/commands` body: an unknown top-level key (such as `actor`), a command of a kind no
  `AuthzCommandSchemaSource` describes, or a command that breaks the schema of its kind: `400 invalid_batch` with
  `field` `commands.<n>.<path>`.

Before, such input reached `AuthzAdmin`, which answered some of it as a `400` with `{ results }` (`invalid_command`)
and ignored unknown keys. A model with its own command kinds must register an `AuthzCommandSchemaSource` for them, or
`POST /authz/commands` refuses them. The built-in and the ReBAC command schemas are closed and capped.

Removed and changed exports:

- `AUTHZ_ADMIN_ROUTES` is removed; `describeAuthzAdminDocument` reads the controller's route table.
- `AUTHZ_ADMIN_SCHEMAS` holds the answer and error schemas only. `AuthzAdminBatch` is exported from the commands
  module; `AuthzAssignmentGrant`, `AuthzAssignmentPatch`, `AuthzLinkCreate`, `AuthzLinkPatch`, `AuthzRuleBody`,
  `AuthzPolicyBody`, `AuthzAttributesPatch` and `AuthzAttributesBody` are now DTO classes (their schemas are
  `ASSIGNMENT_GRANT_SCHEMA`, ..., `ATTRIBUTES_BODY_SCHEMA`).
- `readAssignmentsQuery`, `readHoldersQuery`, `readPageQuery` and `readWriteOptions` take the validated query DTOs
  (numbers and booleans, not strings); `QueryInput` is removed.
- `AuthzAdminController.guarded(fn, domain?)` takes the resolved domain name instead of the request.

### `@spinajs/authz` and `@spinajs/authz-http` — caps

- `authz.http.services[].token` takes at most 1024 characters; a longer configured token fails the configuration check.
- Permission names longer than 256 characters are no longer permissions (`isPermission` false, `parsePermission` throws).

### `@spinajs/authn` — a fifth throttle flow

- `ThrottleFlow` gains `'register'` and `ThrottleParams` gains `register` (`THROTTLE_FLOWS` has five members). A custom
  `AuthnThrottle` or `ThrottleParams` literal must handle the fifth flow.

## New behavior

### `@spinajs/http`

- `@OnError(on, handler, { stages? })` on an action or a controller handles errors of the route chain (`policy`,
  `middleware`, `arguments`, `action`, `after`) by error class and stage. The handler returns a `Response` (answers and
  swallows the error), an `Error` (replaces it) or nothing (observes it). Route handlers run first, then the
  controller's, then the app-wide `ErrorHandlerService`s listed in `http.errors.handlers` (default `[]`). Routes without
  handlers behave as before. New exports: `OnError`, `ErrorStage`, `ErrorContext`, `ErrorClass`, `OnErrorHandler`,
  `OnErrorOptions`, `OnErrorResult`, `ErrorHandlerService`, `IOnErrorDescriptor`, `markStage`, `stageOf`,
  `createOnErrorHandler`, `resolveConfigErrorHandlers`.
- `http.bodyLimits: [{ path, limit }]` (default `[]`) parses bodies under a path prefix with a smaller limit before
  `http.middlewares`; the first prefix match wins, a body over the limit answers 413 and other paths keep the defaults.
  New exports: `createBodyLimitMiddleware`, `parseBodyLimit`, `IBodyLimitRule`.
- `@Body({ sensitive: [...] })` deletes the named fields from `req.body` and drops `req.rawBody` once the argument holds
  them; the authn-http bodies with an inline password use it.
- `CsrfGuard` (`ServerMiddleware`, Order 4, built on `SameOriginGuard`) with `http.csrf.enabled`, `allowedOrigins`,
  `exempt` (route paths after the route prefix, matched as the router matches them) and `ambientCookies`.
  `@CsrfExempt()` on a route or a controller class takes it out of the check, at the path the controller is actually
  served at (`@BasePath({ config })` and `Controllers.add()` included). `isCsrfExempt()` and `CSRF_REFUSED_BODY` are
  exported. A registered subclass of `CsrfGuard` replaces it.
- `@BotCheck(name)` guards a route or a controller with the check `http.bot.checks.<name>`. It runs as the route
  middleware `BotCheckMiddleware` after the policies and before the route arguments are extracted. The client sends the
  provider token in `x-bot-token` (`http.bot.header`); a token over 2048 characters counts as missing.
  - A check runs only when `http.bot.enabled` and the check's `enabled` are both true. Both are off by default; then no
    verifier is built and the route behaves as before.
  - Verifiers are `BotVerifier` services named in `http.bot.verifiers` (`{ service, name, ...options }`, resolved with
    `@AutoinjectService`). An enabled check whose `verifier` or `fallback` names no entry fails the boot with
    `InvalidOption`.
  - Answers (`BotCheckFailed` mapped by `BotCheckFailedResponse`, all `Cache-Control: no-store`): 400
    `{ error: 'bot_check_failed', reason: 'missing' | 'failed', next? }`, where `next` names the check's `fallback`
    verifier after a failed token; 503 `{ error: 'bot_check_unavailable' }` with `Retry-After: 30` when the verifier is
    unavailable and `onUnavailable` is `refuse` (the default). With `onUnavailable: 'allow'` the request goes on and a
    warning is logged at most once a minute per check. The client may name the fallback verifier in `x-bot-verifier`
    (`http.bot.verifierHeader`) when it sends the fallback's token.
- `http.throttle.ipv6Prefix` (default 64, 16 to 128): `ThrottleMiddleware` counts an IPv6 client per prefix. Docs list a
  recommended rule set for the authn routes and note that rules match the resolved path of a controller moved by
  `@BasePath({ config })`.

### `@spinajs/http-bot` (new package)

- `RecaptchaV3Verifier` (score, action, hostname and token age) and `RecaptchaV2Verifier` (hostname and token age) over
  Google's `siteverify`. The call is https only, follows no redirect, has a timeout (`timeoutMs`, default 3000) and
  reads at most 64 KiB. A wrong or missing secret is `unavailable` and logged at error level; the secret is never logged.
  No new npm dependency (global `fetch`).

### `@spinajs/validation`

- `DataValidator.isStrict()`, the protected `StrictValidator` and `createAjv()`, and the exported
  `DEFAULT_STRICT_ID_PREFIXES`.

### `@spinajs/authn` and the authn services

- `@spinajs/authn/schemas` exports shared field schemas: fragments without `$id` (`loginField`, `tokenIdField`,
  `sessionHandleField`, `mfaStepField`, ...), `bodyOf(required, properties, id)` (closed objects),
  `fieldSchema(id, field)`, `AUTHN_FIELD_SCHEMAS` (ids prefixed `authn.`) and `isValidField(schema, value)`, a
  non-coercing check without a container.
- Security-critical services check their input again, each in its existing failure style:
  `LocalPasswordService.requestReset` and `requestCode` (login over 1024: `accepted`, no lookup or mail),
  `redeemVerification` (secret over 1024: `invalid`, audited `malformed`), `LocalPasswordStrategy` and `EmailCodeStrategy`
  (login over 1024: `invalid_credentials`), `DbTokenService.validate` (over 1024), `revoke` and `revokeById` (id over 64),
  `DefaultSessionIssuer.revokeHandle` (over 128), `completeMfa` and `stepUp` (step over 64, response over 65536:
  `invalid_credentials`, audited `mfa.verify` `malformed`).
- **`register` throttle flow.** Defaults: account 3 free then 60 s up to 1 h; ip 10 free then 30 s up to 1 h; a success
  clears nothing. `POST /auth/register` uses it, so registration no longer shares its ip counter with password reset,
  code, verification and token revocation requests. No migration: the flow is part of the key id.
- **IPv6 prefix keys everywhere.** `ipKey(ctx, v6Prefix): ThrottleKey | null` and `ipv6PrefixOf(value)` are new in
  `@spinajs/authn/contracts`, and `identityThrottleKeys` takes an optional third `v6Prefix` argument (without it the
  address is keyed whole, as before). Registration, token revocation, the authn-local reset and code flows, key login
  challenges and the TOTP and reauth identity keys read `authn.throttle.ipv6Prefix`. `throttleIp` and
  `DEFAULT_IPV6_PREFIX` now live in `@spinajs/util`; `@spinajs/authn` re-exports them from its internal `support/ip-key`.
- **Cap on stored passkey challenges.** `authn.webauthn.challenges.maxRows` (default 100000).
  `WebAuthnChallengeStore.put(c, maxRows?)` throws the new `PasskeyChallengesFull` (`@spinajs/authn/contracts`) at the
  cap, for the in-memory and the ORM store; only anonymous login challenges are capped.
- `@spinajs/authn-session`: `sessionCookieSameSite(config)`.

### `@spinajs/authn-http`

- `AuthnIpThrottleMiddleware` (`@IpThrottle(flow, answer, mode)`): on the anonymous routes that read a body (login, code
  login and request, key login and challenge, passkey login, password reset request and redemption, verification,
  registration, token revocation) the client ip is gated in the route's throttle flow before `@BotCheck` and before
  validation; a body the DTO refuses counts against the ip key, so invalid bodies reach the throttled answer after the
  flow's free limit. Registration uses the `register` flow.
- `@ClientContext()` and the `AuthnClientContext` type are exported: the caller's ClientIp, user agent, session and
  principal as one route argument.
- MFA completion and step-up, and re-authentication, check the session state in the new `PendingSessionOnly` and
  `ActiveSessionOnly` policies, so those 401/403 answers still come before the body.
- `POST /auth/tokens/revoke` takes RFC 7009's `token_type_hint` (ignored).
- New answer schemas for the parity routes: `AuthnPasskeyCeremony`, `AuthnPasskeyEntry`, `AuthnRegistrationAnswer`,
  `AuthnTokenUpdated`, `AuthnEmpty`.
- `@BotCheck` on `POST /auth/login` (`login`), `POST /auth/register` (`register`), `POST /auth/password/reset-request`
  (`password_reset`), `POST /auth/code/request` (`code_request`) and `POST /auth/passkeys/challenge`
  (`passkey_challenge`). The shipped config lists each check with `enabled: false`, `verifier: 'recaptcha-v3'` and
  `action` equal to the check name. A refused request makes no throttle attempt and writes no audit event. On login a
  bot refusal answers the 400 above, not the uniform 401 (A02 is unchanged once the check passes).
- `CsrfOriginGuard` now extends `CsrfGuard` and replaces it: the session cookie is an ambient cookie, the own origin
  follows `authn.http.trustProxy`, refusals keep the rate-limited warning. The routes the old allowlist missed
  (`/auth/register`, `/auth/verify`, `/auth/passkeys/login` and `/challenge`, `/auth/keys/challenge`,
  `/auth/tokens/revoke`) are now checked. `assertSameSiteNoneProtected()` is exported.
- `POST /auth/verify` counts the client ip in the `reset` flow before it parses the secret: 429 with `Retry-After`.
  `AddressVerificationResult` gains `{ status: 'throttled'; retryAfterSeconds }`.
- `POST /auth/passkeys/challenge` (anonymous) counts the client ip in the `login` flow: 429 with `Retry-After`; at the
  passkey challenge cap it answers 503 `challenge_store_full` with `Retry-After: 30` and logs one warning. A pending
  session's MFA challenge is not throttled.

### `@spinajs/authn-oidc`

- `POST /auth/oidc/:provider/backchannel-logout` is `@CsrfExempt()`.
- A group longer than 255 characters is dropped, and more than 256 groups leave `claims.groups` absent.

### `@spinajs/authn-testing`

- A22 follows default-deny. "requests without the session cookie are exempt" became "X1 without the session cookie a
  cross-origin request is refused", and the login case with an empty `unauthenticatedRoutes` now expects a refusal.
- `DEFAULT_THROTTLE` and the A06 flow table include `register`.

### `@spinajs/authz` and the authz services

- `@spinajs/authz` exports shared field schemas (`idField`, `permissionField`, `linkTokenField`, ...), `bodyOf`,
  `fieldSchema`, `AUTHZ_FIELD_SCHEMAS` (ids prefixed `authz.`), `isValidField` and `PERMISSION_MAX_LENGTH` (256).
- `AuthzAdmin.execute` refuses a `reason` over 512 and an `idempotencyKey` over 128 characters (`invalid_batch`),
  `readId` an id over 160 (`invalid_command`); `isPermission` is false past 256 characters.
- authz-rbac `DbAssignmentStore`: role over 128, scope type or id over 64 (`invalid_command`) and tags over 512
  characters as stored (`invalid_tags`) are refused before the database.
- authz-rebac `DbTupleStore.write` refuses a tuple the namespaces of a `RebacModel` over the store cannot hold
  (`AuthzConfigError`); `RebacModel.init` binds them with the new `DbTupleStore.checkAgainst`.
- authz-queue: a received change with more than 1000 tags or a tag over 256 characters is dropped; a published one past
  those caps goes out as `tags: ['*']`.

### `@spinajs/authz-http`

- `POST /user/access/checks` validates the list through a route schema (`ACCESS_CHECKS_SCHEMA`, at most 100 entries)
  and each entry against `CLIENT_CHECK_SCHEMA`.
- `GET /authz/explain` caps `principal`, `resource` and `permission` at 256 characters and validates `format`; the
  schemas appear in the OpenAPI document of both routes.
- A link token longer than 512 characters gets the link principal that denies everything, without asking the
  `LinkResolver`; a service header longer than 1024 characters authenticates no service.
- New exports: `AccessChecks()`, `ACCESS_CHECKS_SCHEMA`, `CLIENT_CHECK_SCHEMA`, `ExplainQueryArg()`,
  `EXPLAIN_QUERY_PROPERTIES`, `AccessDomain()` and `AccessDomainArg`.

### `@spinajs/authz-http-admin`

- No route reads `@Req()`. New route args and decorators: `@AdminQuery()` (`AuthzAdminQueryArg`), `@AdminBody()`
  (`AuthzAdminBodyArg`, the whole body), `@AdminBatch()` (`AuthzAdminBatchArg`, validates each command against
  `AuthzCommandSchemaRegistry` at request time) and `@AdminDomain()` (`AuthzAdminDomainArg`). New exports: the DTO
  classes and schemas in `dto/`, `ID_PARAM`, `TYPE_PARAM`, `BATCH_ENVELOPE_SCHEMA`, `AuthzAdminCommandBatch`,
  `adminInputAnswer`, `inputFailure`, `respond`, `refused`, and the `NoStore` route middleware (which now sets
  `Cache-Control: no-store` on `POST /authz/commands` and `POST /authz/links`).
- http-swagger documents the single-command bodies from their DTOs (inline schemas instead of `$ref`s to
  `AuthzAssignmentGrant` and the others); `describeAuthzAdminDocument` adds the batch body, the attribute bodies and the
  query parameters, with the caps.

### `@spinajs/eslint-plugin-authz`

- New rule `@spinajs/authz/no-raw-request` (not in `configs.recommended`): an http controller may not take `@Req()` or
  `@Res()` parameters or call `bodyField()`. Options `decorators` and `functions` add names. The root
  `eslint.config.mjs` turns it on for `packages/{authn,authz}*/src`; `POST /auth/logout` is the one disabled exception.

## Deprecated

- `authn.http.csrf.enabled` and `authn.http.csrf.allowedOrigins` are aliases of `http.csrf.*` until the next major:
  `false` in either key turns the guard off, and both origin lists count. `authn.http.csrf.unauthenticatedRoutes` is
  ignored and no longer shipped. A boot warning names a deprecated key in use.

## Unchanged

- The CSRF 403 body `{ error: { code: 'E_CSRF_ORIGIN', message: 'Cross-origin request refused' } }`, Order 4 before
  `AuthnMiddleware`, and the cookie rule: a request with the session cookie and neither an allowed `Origin` nor
  `Sec-Fetch-Site: same-origin` is refused. The guard still runs before the IP gate, the bot check and validation.
- The caps of the global middlewares that stay outside route arguments, now locked by tests: a session id over 128
  characters never reaches the session store (http and socket), the `Authorization: Bearer` and `x-api-key` values must
  be RFC 6750 b64tokens, and an HTTP signature `Signature-Input` or `Signature` header over 8192 characters fails
  before any key lookup.
- The A02 uniform login failure, the authz client-access conformance and the operationIds.

## Upgrade notes

- Bot checks: nothing changes until you set `http.bot.enabled: true`, configure a verifier and turn a check on. A
  cross-origin client needs `x-bot-token` (and `x-bot-verifier`) in `http.cors.allowedHeaders`.
- A cross-origin browser client (SPA) must be listed in `http.csrf.allowedOrigins`, also when it authenticates with a
  bearer token.
- Clients of the authz admin API that read `{ results }` with `invalid_command` for malformed input must read
  `{ error: { code, field } }`, and send expiries with seconds.

## Dependencies

- `@spinajs/authn` depends on `ajv`; `@spinajs/authz-http` and `@spinajs/authn-oidc` on `@spinajs/validation`.
# Release notes — users: email domain refusal

> Docs: `docs/users/19-email-domains.md`.

## New

- `EmailDomainHook` in `@spinajs/users` refuses an email address whose domain `@spinajs/email-verification` rejects, on `authn.registration` (400 `{ code }`), `users.create` and an email change in `users.update` (403 `{ code }` in users-http). The code is `emailVerification.refuseCode` (default `email_domain_refused`).
- `users.emailDomains.apply { registration, usersCreate, emailChange }` switches each path; all default to `true`. The check does nothing until `emailVerification.enabled` is `true`.
- `@spinajs/users` depends on `@spinajs/email-verification`.

---
# Release notes — authn, authn-http, authn-oidc, users, authz: three extension points move onto action hooks

> Branch `feat/hard-hooks-a`. Docs: `docs/authn/14-action-hooks.md`, `docs/authn/12-integration-hooks.md`,
> `docs/authn/11-impersonation-and-active-role.md`, `docs/authz/10-authz-admin.md`, `docs/authz/15-action-hooks.md`,
> `docs/users/13-impersonation-and-credential-admin-guards.md`, `docs/users/14-role-switch-and-access-response.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `SessionStartHook` is removed; the new action `authn.session.start` replaces it

`SessionStartHook` and its `onStart(kind, session, principal, sessions)` are gone, with no adapter (D17). Register a
before hook on `authn.session.start` instead. `DefaultAuthnService` runs it on the active session a login or an MFA
completion has just issued, before the login is audited as a success, so every session-issuing route is covered:
the password, key, email-code and passkey logins, the MFA completion, and now the OIDC callback, which asked no hook
before. A pending login, a step-up and a re-authentication run none.

- Input: `kind` (`login` or `mfa`), `session`, `principal`, `ctx`; mutable `ceiling`. A ceiling a hook sets is stored
  as the session's `ActiveRole`, as `onStart`'s answer was. The output is the ceiling the session started with.
- Several hooks: a later hook may overwrite an earlier one's ceiling. Check `ctx.input.ceiling === undefined` to keep
  the first choice, as "the first ceiling answered wins" did.
- A refusal, a hook that throws or times out, or a ceiling an `ActiveRole` cannot hold still ends the session, but the
  login now fails as a wrong password does (401 with the login failure body, the one failure answer in the OIDC
  callback) instead of a 500. The `login` event carries `hook:<code>`, or `hook_error` (`failure: 'ceiling'` for an
  unusable ceiling).
# Release notes — authn, authn-http, authn-token, users, users-http: guards and mails move onto action hooks (HARD-HOOKS-B)

> Branch `feat/hard-hooks-b`. Docs: `docs/authn/14-action-hooks.md`, `docs/authn-http/16-credential-admin-routes.md`,
> `docs/authn-http/22-registration-route.md`, `docs/authn-http/23-action-hooks.md`,
> `docs/users/13-impersonation-and-credential-admin-guards.md`, `docs/users/03-user-actions.md`,
> `docs/users/04-action-hooks.md`, `docs/users-http/07-lifecycle-and-sessions.md`, `docs/users-http/08-account-guard.md`,
> `docs/users-http/11-host-services.md`, `docs/authn-token/09-token-profile-policy.md`, `docs/authn-token/10-action-hooks.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `CredentialAdminGuard` is removed

The `CredentialAdminGuard` contract is gone, with no adapter (D17). Who may administer whose credentials is now a
`CredentialAdminRule` of `@spinajs/authn/hooks`: an `ActionHook` on `authn.admin.credentials` with order `-1000`. Its
`before` asks `allowed(actor, target, action)`, the same method with the same answers as before, and refuses with the
answer's code; any answer but `{ ok: true }` refuses `forbidden`. Register it as a class: the credential admin routes
find a rule by its class (`credentialAdminRuleRegistered()`), so a factory registration does not switch them on.

Before:

```ts
@Injectable(SessionStartHook)
export class SupportFirst extends SessionStartHook {
  async onStart(_kind: 'login' | 'mfa', _session: SessionHandle, principal: Principal): Promise<Ceiling | undefined> {
    return principal.attributes.team === 'support' ? { roles: ['support'] } : undefined;
import { Injectable } from '@spinajs/di';
import { CredentialAdminGuard } from '@spinajs/authn/contracts';
import type { CredentialAdminAction, IdentityRef, Principal } from '@spinajs/authn/contracts';

@Injectable(CredentialAdminGuard)
export class HelpdeskGuard extends CredentialAdminGuard {
  async allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction) {
    return action === 'tokens' ? ({ ok: false, code: 'forbidden' } as const) : ({ ok: true } as const);
  }
}
```

After:

```ts
@Injectable(ActionHook)
export class SupportFirst extends ActionHook<'authn.session.start'> {
  readonly actions: readonly ActionPattern[] = ['authn.session.start'];

  before(ctx: BeforeContext<'authn.session.start'>): void {
    if (ctx.input.ceiling === undefined && ctx.input.principal.attributes.team === 'support') ctx.input.ceiling = { roles: ['support'] };
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import { CredentialAdminRule } from '@spinajs/authn/hooks';
import type { CredentialAdminVerdict } from '@spinajs/authn/hooks';
import type { CredentialAdminAction, IdentityRef, Principal } from '@spinajs/authn/contracts';

@Injectable(ActionHook)
export class HelpdeskRule extends CredentialAdminRule {
  async allowed(actor: Principal, target: IdentityRef, action: CredentialAdminAction): Promise<CredentialAdminVerdict> {
    return action === 'tokens' ? { ok: false, code: 'forbidden' } : { ok: true };
  }
}
```

`@spinajs/users`' `OrderedActiveRoleHook` (`authz.principals.roleSwitch.initial`) is now such a before hook. It keeps a
ceiling an earlier hook set. `@spinajs/authn-http` asks no hook any more; it answers the principal narrowed by the
`ActiveRole` the core stored (`startedSession` became `startedPrincipal`, an internal helper).

### `@spinajs/authn` — the impersonation start check is a before hook on `authn.impersonation.start`

`AuthnImpersonationService.start` no longer asks the `ImpersonationGuard`. After its own checks it runs the before
hooks on `authn.impersonation.start`, and they decide. Their input gains `actor`, the principal the guard used to judge
(the actor's facts through this session, narrowed by its role switch). The guard is still asked on every request of
an impersonation session, which it ends when it refuses.

- `@spinajs/users` registers `ImpersonationGuardStartHook`, which asks the registered `ImpersonationGuard`
  (`AuthzImpersonationGuard` or your subclass) and refuses with its code. Apps on `@spinajs/users` need no change.
- **An app with its own `ImpersonationGuard` and without `@spinajs/users` must register a before hook on
  `authn.impersonation.start`**: with no hook on the action every start is refused with `no_guard`, so a guard alone
  never lets an impersonation start unchecked. `FakeImpersonationStartHook` of `@spinajs/authn-testing` shows the shape.
- The answer stays `{ ok: false }` and the `impersonation.start` failure event stays, but a guard refusal is audited as
  `hook:forbidden`, `hook:protected_role` or `hook:escalation` (was the bare code), and a guard that throws as
  `hook_error` (was `guard_error`).

### `@spinajs/authz` — `AuthzCommandValidator` and `ListSupportValidator` are removed

Product rules on admin commands are before hooks on `authz.admin.command`, with no adapter (D17). They run after the
handler's `validate()` and the permission check (the validators ran between the two), and a refusal fails the batch
with `hook:<code>` (a validator answered its own `AuthzAdminFailure` code).

Before:

```ts
@Injectable(AuthzCommandValidator)
export class ContractorExpiryValidator extends AuthzCommandValidator {
  async validate(_actor: Principal, c: AuthzCommand): Promise<void> {
    if (c.kind === 'assignment.grant' && c.role === 'contractor' && !c.expiresAt) throw new AuthzAdminFailure('expiry_required', 'needs an expiry', 'expiresAt');
  }
}
```

After:

```ts
@Injectable(ActionHook)
export class ContractorExpiryRule extends ActionHook<'authz.admin.command'> {
  readonly actions: readonly ActionPattern[] = ['authz.admin.command'];

  before(ctx: BeforeContext<'authz.admin.command'>): void {
    const c = ctx.input.command;
    if (c.kind === 'assignment.grant' && c.role === 'contractor' && !c.expiresAt) ctx.refuse('expiry_required');
  }
}
```

The `ListSupportGuard` chain (`RbacRuleListGuard`, `AbacListSupportGuard`) now runs in `ListSupportHook`, a built-in
before hook on `authz.admin.command` registered at import, with order `Number.MAX_SAFE_INTEGER`. Its answers are
unchanged: `not_list_filterable` with the field `policy` or `rule`, a guard's own `AuthzAdminFailure`, or an
`AuthzConfigError` that rejects the batch. `ListSupportGuard` itself is unchanged.

## Other changes

- `@spinajs/users` depends on `@spinajs/hooks`.
- `authz.admin.command` always has a matching hook now, so every admin command runs through the hooks runner. A
  command no hook changed (by identity and by its JSON, so a `Date` edited in place still counts) is no longer
  validated and permission-checked a second time.
- `@spinajs/authn-testing`: `FakeImpersonationStartHook`; A37 covers `authn.session.start`.
- Every registered rule must allow, and so must every other before hook of the action. A rule that only narrows can sit
  beside the shipped one; to replace the shipped one, `DI.unregister(AuthzCredentialAdminRule)` first.
- `runCredentialAdmin(hooks, input, effect)` runs an effect as the action and fails closed. An effect that no rule
  admitted is refused `ActionRefused('authn.admin.credentials', 'forbidden')`; this covers a rule registered after the
  hooks runner resolved.
- A rule that throws or times out now answers 403 `{ error: 'action_refused', code: 'hook_error' }`. A throwing guard
  used to fail the request.

### `@spinajs/authn`, `@spinajs/authn-http` — `authn.admin.credentials` moves to `@spinajs/authn/hooks`

The action is declared by `@spinajs/authn/hooks`, with `CredentialAdminInput`; `@spinajs/authn-http` re-exports the
type. `input.actor` is now the caller's whole `Principal` (its authn facts included, as a frozen copy), no longer a
`PrincipalRef`; `type` and `id` read as before. The rule is the action's first before hook, so the action's hooks
no longer run "after the guard": a hook of the default order sees only actions a rule admitted.

### `@spinajs/authn-http` — `CredentialAdminGuardRegistered` is now `CredentialAdminRuleRegistered`

The credential admin routes are on while a `CredentialAdminRule` class is registered as an `ActionHook`, and answer 404
`not_found` otherwise. The rule's refusals keep their answers: 403 `forbidden`, `protected_role`, `escalation`, 404
`not_found`, not audited. Another hook's refusal still answers 403 `{ error: 'action_refused', code }`, audited.

### `@spinajs/users` — `AuthzCredentialAdminGuard` is now `AuthzCredentialAdminRule`

Same rules, same constructor options (`{ targets }`, now `AuthzCredentialAdminRuleOptions`). It extends
`CredentialAdminRule` and registers with `@Injectable(ActionHook)`. A subclass registered `.as(CredentialAdminGuard)`
becomes one registered as an `ActionHook`.

### `@spinajs/users-http` — `assertCredentialAdmin` is now `withCredentialAdmin`

`withCredentialAdmin(actor, uuid, action, effect, hooks?)` runs `effect` as `authn.admin.credentials`, so
users-http's admin routes and authn-http's credential admin routes share one rule and one set of hooks. Deactivate,
ban, delete, the admin session list and revoke, and an e-mail or login change of another user run their effect through
it. The answers are unchanged: 403 `forbidden`, `protected_role`, `escalation`; 404 `not_found`; 403 `forbidden` with
no rule. New: another hook's refusal answers 403 `{ error: 'action_refused', code }`, and a rule that throws answers
403 `hook_error`.

### `@spinajs/users-http` — `AccountGuard.assertCanDisable` is removed

The account guard of deactivate, ban and delete is now `AccountDisableHook`, a before hook (order `-1000`) on
`users.deactivate`, `users.ban` and `users.delete` (D17, no adapter). It refuses `self_lockout` and `last_holder` with
the reason as the message, and the routes still answer `403 Forbidden` with that message. It judges every actor but
SYSTEM, so code that calls `deactivate`, `ban` or `deleteUser` with a principal gets the same rule; the CLI runs as
SYSTEM and is not judged.

The rules moved to `AccountStanding` (`disableRefusal`, `demoteRefusal` and the protected helpers that
`DefaultAccountGuard` had). `AccountGuard` keeps only `assertCanDemote`, for the role replacement of
`PATCH /users/:uuid`. `AccountGuard` declares `assertCanDisable?: never`, so a TypeScript subclass that still
overrides it fails to compile. In JavaScript such an override is silently never called:
move the rule into an `AccountStanding` subclass or a before hook of your own. `Security` no longer has an
`AccountGuard` field.

### `@spinajs/users` — `deactivate`, `ban` and `deleteUser` take an actor

`deactivate(identifier, actor = SYSTEM)`, `ban(identifier, reason?, duration?, actor = SYSTEM)` and
`deleteUser(identifier, actor = SYSTEM)`. Their hooks get it as an `ActorView`: `users.deactivate` and `users.delete`
take the new `UsersDisableInput` (`user`, `actor`), and `UsersBanInput` gains `actor`. A hook typed on
`UsersUserInput` for those two actions keeps compiling; the extra key is additive.

## New behavior

- `@spinajs/authn-http`: the mails of `POST /auth/register` moved into `RegistrationMailHook`, an after hook on
  `authn.registration`. It is registered by authn-http and exported. It requests the verification mail of a created
  account and the account-exists mail of a taken address (`authn.http.registration.notifyExisting`). Both outcomes
  take one path, and a failing mail is logged by its error class only, so the route still answers the same 202 either
  way. The mail now goes out before the `identity.register` audit event and is bounded by `hooks.timeoutMs`. Extend it
  and override `send(outcome, ctx)`, or `DI.unregister(RegistrationMailHook)` before boot to send none.
- `@spinajs/authn-token`: the create-time profile check is `TokenProfileHook`, a before hook (order `-1000`) on
  `authn.token.create`. It refuses a profile the registered `TokenProfilePolicy` does not allow with `profile_refused`
  (`PROFILE_REFUSED`). `create` answers that refusal `{ ok: false, code: 'invalid_scope' }` and audits nothing, as
  before. `validate` still asks the policy on every request. A `DbTokenService` built with `new` and no `Hooks` no
  longer checks the profile at create; its tokens still fail `validate`.

# Release notes — users, users-http, authn-local, authz-convert: users actions on action hooks

> Branch `feat/ory-hook-4`. Docs: `docs/users/04-action-hooks.md`, `docs/users/03-user-actions.md`,
> `docs/users/05-lifecycle-mails.md`, `docs/users/07-identity-and-password-stores.md`, `docs/users/08-authn-event-sinks.md`,
> `docs/authz-convert/05-findings-and-refusals.md`.

## BREAKING CHANGES

### `@spinajs/users` — the create middleware is removed

`users.actions.create.beforeCreate` / `afterCreate` and the `CreateMiddleware` type are gone, with no adapter (D17).
users no longer reads `users.actions`; a config that still declares it changes nothing. Write an `ActionHook` of
`@spinajs/hooks` on `users.create` instead.

Before:

```ts
// config/users.ts
import type { CreateMiddleware, User } from '@spinajs/users';

const activateTrusted: CreateMiddleware = (u: User) => {
  if (u.Email.endsWith('@acme.com')) u.IsActive = true;
  return u;
};
const mirror: CreateMiddleware = async (u: User) => {
  await crm.upsertContact({ externalId: u.Uuid, email: u.Email });
  return u;
};

export default {
  users: { actions: { create: { beforeCreate: [activateTrusted], afterCreate: [mirror] } } },
};
```

After:

```ts
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, AfterContext, BeforeContext } from '@spinajs/hooks';
import '@spinajs/users';

@Injectable(ActionHook)
export class AcmeAccounts extends ActionHook<'users.create'> {
  readonly actions: readonly ActionPattern[] = ['users.create'];

  before(ctx: BeforeContext<'users.create'>): void {
    if (ctx.input.user.Email.endsWith('@acme.com')) ctx.input.user.IsActive = true;
  }

  async after(ctx: AfterContext<'users.create'>): Promise<void> {
    await crm.upsertContact({ externalId: ctx.output.User.Uuid, email: ctx.output.User.Email });
  }
}
```

What changes for a migrated middleware:

- A hook gets the user's columns as plain data (`UserDraft` before, `UserView` after) and the actor as an
  `ActorView` (no `identity`), never a `User` model, and no password. `before` may also change `data` (`Email`, `Login`, `Id`, `Metadata`) and `roles`, or refuse with
  `ctx.refuse(code)`: `create()` then throws `ActionRefused` and writes nothing.
- What a hook changes is checked again: email and login, uniqueness, the password policy, protected metadata, the
  role dry run. A middleware that set a taken `Login` used to fail on the unique index; the hook gets
  `UserAlreadyExists`. `Uuid` and the password marker stay `create()`'s.
- An `after` hook runs once the invite is out. Its error is logged and `create()` resolves: it is no longer
  `UserCreatedIncomplete`.
- Hooks are read when `Hooks` boots: register them before the app boots.

### `@spinajs/users` — `UserAccountSink` is removed

The `AuthnEventSink` that wrote `PasswordSetAt` and activated invited accounts is gone (D17).
`UserPasswordStateHook`, an after hook on `authn.password.change`, `.set` and `.reset.redeem`, does the same work,
the FEAT-2 verification mark of an invite redeem and the race guard against a deactivation included. A subclass of
`UserAccountSink` becomes a subclass of `UserPasswordStateHook` (the protected `recordPasswordSet()` and
`activateInvited()` stay). A `LocalPasswordService` built with `deps` (tests) needs `hooks` for it to run.

### `@spinajs/users` — a failing lifecycle mail no longer fails the action

The lifecycle mails moved from the actions into `UserLifecycleMailHook` (D18), registered by users and on by default.
A missing `users.email.<name>` entry or a queue that refuses the mail is logged on the `users` log and the action
resolves; before, the action threw after its state was stored. `DI.unregister(UserLifecycleMailHook)` before boot
sends none.

## New behavior

- `@spinajs/users` runs `create`, `updateUser`, `activate` (of an inactive account), `deactivate`, `ban`, `unban`,
  `deleteUser`, `setUserMeta` and `expirePassword` through `@spinajs/hooks` as `users.create`, `users.update`,
  `users.activate`, `users.deactivate`, `users.ban`, `users.unban`, `users.delete`, `users.metadata.set` and
  `users.password.expire`. Mutable: `users.create` `user`, `data`, `roles`; `users.update` `data`; `users.ban`
  `reason`, `duration`; `users.metadata.set` `meta`. Every action is refusable and throws `ActionRefused`. Session and
  token revocation, user events and state writes stay inline once an action proceeds. Without a hook nothing changes.
- `@spinajs/users`: a `users.create` refusal during a self-service registration spends the registrar's equivalent
  hash, so the route's 202 costs the same for a new and a taken address.
- `@spinajs/users-http`: the admin routes answer a refusal of their own users action with 403
  `{ error: 'action_refused', code }` (`hook_error` for a failed hook).
- `@spinajs/authn-local`: the `authn.password.reset.redeem` after output of a redeem that set a password carries the
  identity (`PasswordResetOutput`, `{ status: 'reset', purpose, id }`). The answer to the caller is unchanged.
- `@spinajs/authz-convert`: `rbac.actions.create.beforeCreate` / `afterCreate` with entries are a manual
  `create-middleware` finding ("rewrite as an ActionHook on users.create"); empty lists are left out with a note. The
  other keys of `rbac.actions` are carried.

# Release notes — authn, authn-oidc, authn-testing: action hooks in the authn core

> Branch `feat/ory-hook-2`. Docs: `docs/authn/14-action-hooks.md`, `docs/authn/12-integration-hooks.md`,
> `docs/authn/01-authentication-flow.md`, `docs/authn-oidc/07-login-hooks.md`, `docs/authn-testing/02-fake-authn-service.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `ExternalLoginHook` is removed

`ExternalLoginHook` and its `afterLogin(identity, external)` are gone, with no adapter (D17). Register an
`ActionHook<'authn.login.identified'>` of `@spinajs/hooks` instead: it runs at the same point of the login (the identity
and its status known, before the MFA policy and the session) and reads `ctx.input.identity` and `ctx.input.external`.

Before:

```ts
import { Injectable } from '@spinajs/di';
import { ExternalLoginHook } from '@spinajs/authn';
import type { ExternalSubject, IdentityRef } from '@spinajs/authn';

@Injectable(ExternalLoginHook)
export class SyncGroups extends ExternalLoginHook {
  async afterLogin(identity: IdentityRef, external: ExternalSubject): Promise<void> {
    await syncGroups(identity, external.claims?.groups);
  }
}
```

After:

```ts
import { Injectable } from '@spinajs/di';
import { ActionHook } from '@spinajs/hooks';
import type { ActionPattern, BeforeContext } from '@spinajs/hooks';

@Injectable(ActionHook)
export class SyncGroups extends ActionHook<'authn.login.identified'> {
  readonly actions: readonly ActionPattern[] = ['authn.login.identified'];

  async before(ctx: BeforeContext<'authn.login.identified'>): Promise<void> {
    const { identity, external } = ctx.input;
    if (external) await syncGroups(identity, external.claims?.groups);
  }
}
```

What changes for a migrated hook:

- It runs for every interactive login, a password login included; `input.external` is set only for an external one.
  Check it, as above.
- Hooks are read when the `Hooks` runner boots: register them before the app boots. A hook registered later does not
  run, and a hook class that cannot be built fails the boot instead of the login.
- `ctx.refuse(code)` fails the login with the opaque answer and audits `hook:<code>`. A throw, or a hook slower than
  `hooks.timeoutMs`, still fails it with `hook_error`; the audit data now names the hook class and the failure
  (`data.hook`, `data.failure`) instead of the error class.
- A hook may replace `attributes`, which reach the principal as `extra.attributes`.

### `@spinajs/authn-testing` — `RecordingExternalLoginHook` is removed

`FakeAuthnService`'s `hooks` option takes a `Hooks` runner (`@spinajs/hooks`) instead of
`() => readonly ExternalLoginHook[]`, and runs `authn.login.identified` for interactive logins as the core does.

## New behavior

- `@spinajs/authn` runs its actions through `@spinajs/hooks`: `authn.login` (before the throttle and every strategy;
  `credentials` mutable; not for `ctx.purpose: 'request'`), `authn.login.identified` (`attributes` mutable),
  `authn.mfa.verify`, `authn.reauth`, `authn.session.stepUp`, `authn.impersonation.start`, `authn.impersonation.stop`
  (not refusable), `authn.link` and `authn.unlink`. A refusal keeps each flow's answer of today and audits
  `hook:<code>`; a failing hook audits `hook_error`. With no hook registered nothing changes.
- `@spinajs/authn-oidc`: the back-channel logout route runs `authn.logout.backchannel` around the revocation; it is not
  refusable.
- `@spinajs/authn-testing`: behaviour rule A37 (`A37/core`, `A37/flow`), the `hooks` port and its `KitActionHooks`
  adapter.
- `@spinajs/hooks`: `typesVersions` for the `testing` subpath, so a CommonJS build resolves `@spinajs/hooks/testing`.
- Hooks get deep, frozen copies of the values they may not change (`hookView`, `hookCopy` for mutable keys, exported
  from `@spinajs/authn` and the new `@spinajs/authn/hooks` subpath with `hookRefusalOf`). An action with no matching
  hook runs as before, without building its input.

# Release notes — authn-http, authn-oidc: fresh re-authentication that refreshes the session

> Branch `feat/ory-flow-4`. Docs: `docs/authn/09-fresh-authentication.md`, `docs/authn-http/08-login-logout-and-mfa-routes.md`,
> `docs/authn-oidc/01-login-flow.md`, `docs/authn-oidc/09-security.md`.

## New behavior

- `POST /auth/reauth` in `@spinajs/authn-http` (`AuthnReauthController`): body `{ password }` with the session cookie.
  It re-authenticates through `AuthnService.reauthenticate` (the `reauth` throttle) and then moves the session to a new
  id with `SessionIssuer.reissue(h, { authenticatedAt: now })`, so `FreshAuth` routes pass without `reauthPassword`
  for `authn.freshAuth.maxAgeSeconds`. 200 with the new session cookie; the login failure body without `Retry-After`
  for a wrong or throttled password; 401 without a session; 403 `mfa_pending` or `impersonating`.
- `GET /auth/oidc/:provider/reauth` in `@spinajs/authn-oidc`: the same for a user who logs in through the provider. The
  authorization request carries `prompt=login` and `max_age=0`; the callback refuses an ID token whose `auth_time` is
  missing, in the future or before the flow start minus `clockSkewSeconds`, needs the session that started the flow
  and a subject already linked to its identity, and then reissues the session with a fresh `authenticatedAt`.
- The inline `reauthPassword` of a `FreshAuth` route is unchanged: it counts for that request only.
- `@spinajs/authn-oidc`: the flow cookie has a third mode, `reauth` (`OidcFlowMode`), bound to a session like `link`.
  `AuthorizationRequest.reauth` and `IdTokenRules.authenticatedSince` are new optional members.
- `@spinajs/authn-testing`: the `reauth` route builder, the `A13/oidc` facet and three A13 cases.
  `FakeAuthnService.reauthenticate` resolves an external subject through its link, as the core does, and
  `MemorySessionIssuer` throws `InvalidOperation` for a session that is gone.

# Release notes — authn, authn-session, authn-http: step-up of an active session

> Branch `feat/ory-flow-1`. Docs: `docs/authn/01-authentication-flow.md`, `docs/authn/08-session-contract.md`,
> `docs/authn-session/01-issuing-and-restoring-sessions.md`, `docs/authn-http/08-login-logout-and-mfa-routes.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `SessionIssuer` and `AuthnService` have new abstract methods

`SessionIssuer.reissue(h, change)` and `AuthnService.stepUp(session, step, response, ctx)` are abstract. A class that
extends either outside this repository must implement it, or the build fails. `DefaultSessionIssuer`,
`DefaultAuthnService` and the `MemorySessionIssuer` and `FakeAuthnService` fakes of `@spinajs/authn-testing` do.

The `SessionIssuer` contract changes: it no longer promises that the facts of a live session never change.
`elevate` still refuses an active session; `reissue` is the one way to change an active session's facts.

## New behavior

- `SessionIssuer.reissue(h, change)` moves an active session to a new id with `change` (`assurance: 'aal2'`, `mfa`,
  `authenticatedAt`) merged into its facts. Data, subject, impersonator, creation and expiry are kept, a pending
  session is refused, and a revocation that lands during the move stays in force.
- `AuthnService.stepUp(session, step, response, ctx)` raises an active `aal1` session to `aal2` with any step the
  identity is enrolled in, or a recovery code (step `recovery`). It counts in the `mfa` throttle flow and audits
  `mfa.verify` and `session.rotate` (reason `step_up`). An `aal2` session succeeds unchanged; a pending or impersonated
  session fails.
- `POST /auth/mfa/step-up` in `@spinajs/authn-http`: body `{ code, step? }` with the session cookie. 200 with the new
  session cookie, the login failure body on a wrong code (with `Retry-After` when throttled), 401 without a session,
  403 `mfa_pending` for a pending session.
- `@spinajs/authn-testing`: behaviour rule A34 (`A34/store` in `runSessionIssuerConformance`, `A34/http`) and the
  `mfaStepUp` and `mfaGated` route builders.
# Release notes — authn-http, authn-oidc: OIDC RP-initiated logout

> Branch `feat/ory-flow-3`. Docs: `docs/authn-oidc/12-rp-initiated-logout.md`, `docs/authn-http/08-login-logout-and-mfa-routes.md`.

## New behavior

- `@spinajs/authn-http`: `AuthnLogoutExtension` (`afterLogout(session, req)`, registered with `Array.ofType`). `POST /auth/logout`
  runs the extensions after it revoked and audited the session. The first redirect wins: a navigation request gets
  `303` to it, any other client `200 { endSession }`. Without an extension, or when none names a redirect, the answer is
  today's `200`. A failing extension is logged and skipped.
- `@spinajs/authn-oidc`: `OidcLogoutExtension` sends an OIDC session to the provider's `end_session_endpoint` with
  `client_id`, `post_logout_redirect_uri` and `logout_hint` (the IdP `sid`). Discovery reads `end_session_endpoint`; a
  provider without one, a password session and any other session are not redirected.
- New config `authn.oidc.providers.<name>.logout.storeIdToken` (default `false`): keep the validated ID token in the
  session and send it as `id_token_hint`. `logout.postLogoutRedirectUri` overrides the default `<origin>/`.

# Release notes — authn, authn-session, authn-oidc, session stores: OIDC back-channel logout

> Branch `feat/ory-flow-2`. Docs: `docs/authn-oidc/11-backchannel-logout.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `SessionIssuer` has a new abstract method

`revokeByExternal(provider, sid)` is abstract. A class that extends `SessionIssuer` outside this repository must
implement it. `DefaultSessionIssuer` and the kit's `MemorySessionIssuer` do.

### `@spinajs/authn-session` — `SessionProvider` has a new abstract method

`deleteByExternalKey(externalKey)` is abstract, and a store should persist the new optional `ISession.ExternalKey`.
`MemorySessionStore`, `DbSessionStore`, `RedisSessionStore` and `DynamoDbSessionProvider` do.

## New behavior

- `POST /auth/oidc/:provider/backchannel-logout` (OpenID Connect Back-Channel Logout 1.0): a valid `logout_token`
  with `sid` ends the sessions of that IdP session; one with only `sub` ends every session of the linked identity.
  `200` with `Cache-Control: no-store`, else `400 { "error": "invalid_request" }`. Each `jti` is claimed once in the
  `NonceStore`.
- An OIDC login whose ID token carries `sid` stores `AuthnFacts.external = { provider, sid }`; other external logins
  store `{ provider }`. `ExternalSubject.sid` carries it from the strategy.
- `session-provider-db`: migration `UserSessionExternalKey_2026_10_21_00_01_00` adds the indexed `ExternalKey`
  column. `session-provider-redis`: sets `session:external:<ExternalKey>`. `session-provider-dynamodb`: attribute
  `ExternalKey`, found with a consistent Scan.
# Release notes — authn, authn-session: the memory session store is refused in production

> Docs: `docs/authn-session/04-session-stores.md`, `docs/authn/13-configuration-and-boot-checks.md`.

## BREAKING CHANGES

### `@spinajs/authn-session` — `MemorySessionStore` fails the boot outside development and test

When `DefaultAuthnService` resolves, `DefaultSessionIssuer.checkConfiguration` asks its store, and
`MemorySessionStore` throws `InvalidOption` unless the app env is development or test. An unset env counts as
production. Sessions in process memory vanish on restart and are not shared between instances.

Migrate with one of:

- use a shared store, for example `authn.session.service: 'DbSessionStore'` from `@spinajs/session-provider-db`;
- set `authn.session.allowMemoryStore: true` for a single-process deployment that accepts the loss.

## New behavior

- `authn.session.allowMemoryStore` (boolean, default `false`).
- `SessionIssuer.checkConfiguration?(booting)` and `SessionProvider.checkConfiguration?(booting)` are optional boot
  hooks, called like the throttle hook. A custom issuer or store may refuse a configuration it cannot run on.
- `@spinajs/authn-testing`: `BootSpec.sessionStore` (`'memory'` or `'durable'`) and the A24 cases for it.
# Release notes — authn-local: legacy password hashes with rehash on login

> Branch `feat/ory-feat-7`. Docs: `docs/authn-local/15-migrating-password-hashes.md`.

## New behavior

- `authn.local.legacyHashes` (default `[]`) lists the imported hash formats that verify: `'bcrypt'` (`$2a$`, `$2b$`,
  `$2y$`, via the new dependency `bcryptjs`) and `'pbkdf2'` (`$pbkdf2-sha256$<iterations>$<salt>$<hash>`, via
  `node:crypto`). Both are off unless listed, so nothing changes for an existing deployment.
- A legacy verify runs through the same `ConcurrencyLimiter` as argon2, so `hasher.maxConcurrent` and
  `hasher.maxQueue` bound it and a full queue still answers `throttled`.
- A successful login replaces the legacy hash with argon2id through the existing compare-and-set rehash. The argon2 cost
  stays pinned.
- `Argon2PasswordHasherOptions.legacyHashes` and the exported `LegacyHashKind` type.

# Release notes — authn, authn-local, authn-http, authn-orm, email: email one-time code

> Branch `feat/ory-feat-3`. Docs: `docs/authn-local/15-email-codes.md`, `docs/authn-http/22-code-routes.md`, `docs/authn-http/08-login-logout-and-mfa-routes.md`.

## New behavior

- `EmailCodeMfaStep` (step `email-code`) is a second factor by a 6-digit code mailed to the account's verified address. List it in `authn.mfa.steps`. After a password login the client calls the new `POST /auth/mfa/challenge` (pending session; 202 always), then `POST /auth/mfa/verify` with the code. The session becomes `aal2`.
- `EmailCodeStrategy` (strategy `email-code`, credentials `{ kind: 'email-code', login, code }`) logs in with a mailed code: `POST /auth/code/request` answers 202 for every login, `POST /auth/code/login` logs in once with method `email-code` at `aal1`. List it in `authn.strategies`.
- A code is a `SecretStore` secret of purpose `email-code`, valid for `authn.local.emailCode.ttlSeconds` (default 600) and single use, with five verify attempts per code, counted with single-use tickets in the `SecretStore`. The queued `AuthnMailJob` holds no code: `PasswordService.deliver` issues it when the mail is delivered.
- Enrolment in the step needs `IdentityStatus.addressVerified === true`. A code login mails nothing to an address the store reports unverified.
- New mail purpose `code`, template `authn/code.mjml` (the code large, no link), `email.password.code.subject` (default "Your sign-in code") and `email.password.code.template`. The template model has `Code`; the code is redacted like a secret.
- `POST /auth/code/request` and `POST /auth/code/login` are in the default `authn.http.csrf.unauthenticatedRoutes`, so the origin guard checks them without a session cookie.
- New audit event type `code.request`.

## For implementers

- `MfaStep.challenge?(id, ctx)` is optional; a step that delivers a code out of band implements it.
- `MfaEnrolmentMarks` (`has`, `mark`, `unmark`) is a new contract for steps that keep no secret. `@spinajs/authn-orm` registers `DbMfaEnrolmentMarks`, which keeps marks as confirmed `authn_mfa` rows, so `MfaEnrolments` and the login refusal for an unlisted step cover them.
- `SecretStore.issue(identity, purpose, ttlSeconds, value?)` takes an optional chosen value. `DbSecretStore` and `MemorySecretStore` support it; a custom store that ignores it makes the email code throw `InvalidOperation`.
- `PasswordService` has two more optional methods, `requestCode(login, ctx)` and `challengeCode(id, ctx)`, which `LocalPasswordService` implements; `PasswordMail` has an optional `code`.
- `@spinajs/authn-testing`: rule `A36`, `MemoryMfaEnrolmentMarks`, `FakeMfaStep({ challenge: true })`, and `OutboxPort.secretFor(id, 'code')`.
- There are no HTTP routes to enrol, confirm or disable the step yet: call `EmailCodeMfaStep` from your own routes.

# Release notes — authn, authn-http, users, email: self-service registration

> Docs: `docs/authn-http/22-registration-route.md`, `docs/users/18-self-service-registration.md`.

Not breaking: registration is off until `users.registration.enabled` is set, and every new contract member is optional or new.

## New behavior

- `POST /auth/register` in `@spinajs/authn-http`: body `{ login, email, password, confirmPassword? }`. It answers
  `202 { "status": "accepted" }` for a new address and for a taken one alike. A new account is sent a verification mail
  (address verification). The owner of a taken address is sent an `account-exists` mail with no secret that links to the
  reset page; `authn.http.registration.notifyExisting: false` turns that mail off. The password policy runs with the login
  and the email as context (400 `password_rejected`). Each request counts in the `reset` throttle flow, keyed on the
  client ip and the address.
- `@spinajs/authn`: the `IdentityRegistrar` contract, the audit type `identity.register` and the optional
  `PasswordService.notifyAccountExists()`.
- `@spinajs/users`: `UserIdentityRegistrar` over `create()`, provided while `users.registration.enabled` is `true`
  (default `false`). `users.registration.activate` (default `true`) activates the new account at once.
- `@spinajs/authn-local`: the mail purpose `account-exists`; `LocalPasswordService.notifyAccountExists()` dispatches it
  and `deliver()` sends it without issuing a secret.
- `@spinajs/email`: the built-in `authn/account-exists.mjml`, subject `You already have an account`
  (`email.password.account-exists.*`). A mail without a secret links to the page as it is and redacts nothing.
- `@spinajs/authn-testing`: the A35 behaviour rule, the `registrar` harness port and `FakeIdentityRegistrar`;
  `OutboxPort.sent()` counts the mails of a purpose.

# Release notes — authn, authn-token, authn-http: revoke a token by its plaintext

> Branch `feat/ory-flow-5`. Docs: `docs/authn-token/01-token-service.md`, `docs/authn-http/14-api-token-routes.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `TokenService` has a new abstract method

`revokeByPlaintext(raw, ctx)` is abstract. A class that extends `TokenService` outside this repository must implement
it, or the build fails. `DbTokenService` and `MemoryTokenService` of `@spinajs/authn-testing` do.

## New behavior

- `TokenService.revokeByPlaintext(raw, ctx)` revokes the token a secret belongs to and answers `true`; an unknown,
  malformed, already revoked or out-of-grace secret answers `false`. The previous secret of a rotation revokes the
  token while its grace lasts. It evicts the validation cache, publishes on the `CredentialChangeBus` and audits
  `token.revoke` with `reason: 'self'`.
- `POST /auth/tokens/revoke` in `@spinajs/authn-http` (RFC 7009 style): body `token`, no session, always `200 {}`.
  Each request counts in the `reset` throttle flow keyed on the client ip, shared with the password reset routes; a
  refusal answers 429 with `Retry-After`.
- `runTokenServiceConformance` covers the method.
# Release notes — authn-local: breached-password check and identifier similarity

## New behavior

- `HibpPasswordBlocklist` checks every new password (change, set, reset, invite redeem) against the Have I Been Pwned
  range API: only the first five hex characters of the SHA-1 are sent, with `Add-Padding: true`. It fails open after
  `authn.local.hibp.timeoutMs` (default 2000) or on a network or HTTP error, and logs one warning.
  `authn.local.hibp.url` (default `https://api.pwnedpasswords.com/range/`) can point at a mirror.
- The identifier similarity rule refuses with the new violation `similar_to_identifier` a password equal to,
  containing (ignoring case) or within two edits of the login, the email, its local part or the name.
  `authn.local.policy.similarity` (default `true`) turns it off.
- `redeemReset` resolves the login before the policy, so the similarity rule sees the account's identifiers; a
  violation still leaves the secret usable.

## Breaking changes

- The shipped `authn.local.policy.blocklist` is `'HibpPasswordBlocklist'` unless the app env (`--env`, `APP_ENV`,
  `NODE_ENV`) is development or test, so production deployments make an outbound HTTPS call per password change. Set
  `authn.local.policy.blocklist: null` to opt out.
- `PasswordViolation` gains `similar_to_identifier`; an exhaustive `Record<PasswordViolation, …>` needs the new key.
- `PasswordService.check`, `LocalPasswordPolicy.check` and `PasswordBlocklist.isBlocked` take an optional
  `PasswordPolicyContext` (`{ login?, email?, name? }`, exported by `@spinajs/authn`). Existing implementations stay
  source-compatible; a custom `PasswordService` should forward it to its policy.
# Release notes — authz-rebac: relationship-based access (ReBAC)

## New behavior

- New package `@spinajs/authz-rebac`: `RebacModel`, an `AuthorizationModel` that answers from relation tuples
  (`doc:d1#viewer@group:eng#member`) under namespaces configured in `authz.rebac.namespaces`, Keto's OPL as JSON:
  relations with their allowed subject types, and permissions as rewrites (computed userset `'viewer'`,
  tuple-to-userset `'parent->view'`, `union`, `intersection`, `exclusion`). `authz.rebac.permissions` maps a
  permission to `<namespace>#<name>`. Bad namespaces fail the boot with `AuthzConfigError`.
- A check whose only proof lies deeper than `authz.rebac.limit.maxDepth` tuple hops (default 8), or that runs past
  `limit.maxCalls` node evaluations (default 10000), is indeterminate (`model_error`). Cycles of subject sets end
  without a grant.
- Tuples live in a `MemoryTupleStore` or a `DbTupleStore` over the new `authz_rebac_tuple` table (migration
  `AuthzRebac_2026_10_21_00_00_00` on the `authz` connection alias).
- `filter()` gets the residual `native:rebac.check`; `.accessible()` lists get the SQL plan term `rebac.tuples`
  (`RebacTuplesTerm`), for every rewrite but exclusion.
- `AuthzAdmin` gains `tuple.write`, `tuple.delete` (permission `authz:tuples.manage` on the tuple's object), the
  `tuples` query (`authz:tuples.read`) and the tuple part of `scope.forget`. Importing
  `@spinajs/authz-rebac/http` adds both commands to `POST /authz/commands` of `@spinajs/authz-http-admin`.
- `@spinajs/authz-testing` adds behaviour rule B49 (facets `engine`, `rebac`), run by `@spinajs/authz-rebac`.

## Migration

Nothing changes for apps that do not install the package. To use it, register a `RebacModel` and its store, run
the migration, and grant `authz:tuples.manage` / `authz:tuples.read` to tuple administrators.

# Release notes — bounded cleanup and the `Expiration` index

## New behavior

- `DbSessionStore.cleanupExpired` deletes expired sessions `authn.session.db.cleanupBatch` rows at a time (default 500)
  instead of with one unbounded `DELETE`. A new migration, `UserSessionExpirationIndex_2026_10_21_00_00_00`, adds
  `user_sessions_expiration_idx`; it runs with the other `session-provider-connection` migrations.
- `DbTokenService.deleteExpired` pages through the due rows 500 ids at a time instead of reading every id first.
- `AuthnAuditRetention` in `@spinajs/authn-orm` deletes `authn_audit` rows older than `authn.audit.retentionDays`,
  on a timer when `authn.audit.purgeInterval` (ms) is set, and `authn:audit-purge` runs it once. Both keys are unset
  by default, so existing deployments keep every row. `@spinajs/authn-orm` now depends on `@spinajs/cli`.
# Release notes — authn, authn-token, authn-http: token rotation and narrowing

> Branch `feat/ory-feat-6`. Docs: `docs/authn-token/01-token-service.md`, `docs/authn-http/14-api-token-routes.md`.

## BREAKING CHANGES

### `@spinajs/authn` — `TokenService` has two new abstract methods

`rotate` and `update` are abstract. A class that extends `TokenService` outside this repository must implement them, or
the build fails. `DbTokenService` and the new `MemoryTokenService` of `@spinajs/authn-testing` do.

### `@spinajs/authn-token` — a migration to run

`AuthnTokenRotation_2026_10_21_00_00_00` adds the nullable `PreviousToken` and `PreviousValidUntil` columns to
`rbac_access_tokens` and a unique index on `PreviousToken`. Run the ORM migrations before starting the new version.
A subclass of `TokenOwnerResolver` that overrides `tokenByHash` must now match the token whose `Token` **or**
`PreviousToken` equals the hash.

## New behavior

- `TokenService.rotate(owner, id, ctx, { graceSeconds? })` replaces the secret of a live token and keeps its id, name,
  roles, scope and expiry. The old secret stops at once, or after `graceSeconds` (0 to 604800). It evicts the validation
  cache, publishes on the `CredentialChangeBus` and audits `token.rotate`.
- `TokenService.update(owner, id, change, ctx)` renames a token, narrows its roles to a subset and shortens its expiry. It
  never widens: an added role is `invalid_scope`, a later expiry `invalid_expiry`. It audits `token.update`.
- `POST /user/tokens/:uuid/rotate` (fresh auth) and `PATCH /user/tokens/:uuid` in `@spinajs/authn-http`.
- `AuthnEventType` gains `token.rotate` and `token.update`.
- `runTokenServiceConformance` covers both methods; `MemoryTokenService` is a token service over memory for tests.

# Release notes — authn-token, authn-keys: credential cache

## New behavior

- `DbTokenService.validate` serves a successful result from memory for `authn.token.cache.ttlSeconds` (default 10;
  `0` turns it off), keyed by the token hash. A hit runs no query and no `IdentityStore.status` read; the token's
  expiry is still checked. On a miss the default `UsersTableTokenOwnerResolver` reads the token and its owner in one
  statement (new `TokenOwnerResolver.tokenByHash`). A subclass that overrides `refOf` to name owners differently must
  also override `tokenByHash`.
- `DefaultKeyRegistry.byId` serves a key from memory for `authn.keys.cache.ttlSeconds` (default 10), through the new
  `CachedKeyStore`.
- New `CredentialChangeBus` contract in `@spinajs/authn/contracts`, with the in-process default
  `InProcessCredentialChangeBus` (`@spinajs/authn/bus`). Token revocations publish `{ kind: 'token' }`,
  `revokeAllFor` publishes `{ kind: 'identity' }`, key revocations publish `{ kind: 'key' }`; the caches evict on
  every change. Other processes see a change within the ttl (decision D9).
- A status change of an owner that does not revoke its tokens (a ban through `@spinajs/users` does) takes effect
  within the token cache ttl, or at once when the code that changes it publishes `{ kind: 'identity' }`.

# Release notes — authn: no per-request writes on the token and key path
# Release notes — per-request authz domain resolver

> Branch `feat/ory-arch-2`. Docs: `docs/authz/05-domains.md#per-request-domains`.

## Features

### `@spinajs/authz-http`, `@spinajs/authz-http-admin` — the domain of a request can be chosen per request

- New `AuthzDomainResolver` (`resolve(req, fallback)`). `@Access`, the explain route, `/user/access`,
  `/user/access/checks` and the `/authz` admin routes check in the domain it names. `fallback` is the
  domain the route, the controller or the config names today.
- The default `StaticDomainResolver` returns the fallback: an app that registers no resolver behaves as before.
  Register your own with `@Injectable(AuthzDomainResolver)`; the last registered wins.
- A name that is not the fallback and that no live domain bears answers 403 `unknown_domain` (admin routes:
  `{ error: { code: 'unknown_domain' } }`) and the action does not run.
- `AuthzDomainResolver`, `StaticDomainResolver`, `UnknownAuthzDomain` and `resolveAuthzDomain(req, fallback)` are exported.
  `resolveAuthzDomain` asks the resolver once per request and fallback.
- New behaviour rule B48. The authz-http test harness resolves the domain from the `x-authz-domain` header.

# Release notes — conditional allows are settled on the row (M1)

> Branch `feat/ory-sec-1`. Docs: `docs/authz-http/01-protecting-routes.md#conditional-allows`.

## BREAKING CHANGES

### `@spinajs/authz-http`, `@spinajs/http-socket` — a conditional allow loads the row by default

- `@Access` and `@SocketAccess` on a resource with an id now settle a conditional allow (an owner
  rule, a relation grant, an ABAC condition on `resource.*`) against the row the domain's
  `ResourceAdapter` loads. The route runs with a `TRUE` residual, or answers 403 with the reason of the
  check against the row. No adapter that can load the type, or no row: 403 `unknown_resource`.
- Before, such an allow reached the action unless the route said `subject: 'load'`. A route that did
  not apply `req.storage.AuthzDecision.residual` itself let every caller holding the conditional grant
  reach every id.
- New option `conditional: 'load' | 'action'` (default `'load'`). `'action'` restores the old
  behaviour for a route whose action applies the residual itself.
- `subject: 'load'` still works and means `conditional: 'load'`. `subject: 'none'` no longer opts out:
  use `conditional: 'action'`.
- A type-level resource (no extractor, `{ type }`) loads nothing: list routes keep their residual for
  `.accessible()`.
- How to move: give every route that relies on a conditional allow reaching its action, and applies
  the residual there, `conditional: 'action'`. A route with an id whose type no adapter can load (no
  `load()`) now answers 403 on a conditional allow; give the adapter `load()`.

### `@spinajs/authz-orm` — the runtime guard flags a primary-key load under a conditional route decision

- In the `test` env (and as a warning in `development`), `get(id)`, `where(pk, id)` and
  `findOrFail([id])` of an `@AccessResource` model inside a route whose decision is conditional (a
  type-level rule, or `conditional: 'action'`) are flagged like any unguarded select. Use
  `.accessible(permission)`, or drop `conditional: 'action'` so the route settles the decision on the
  row. Code outside a request is unchanged.

---
# Release notes — principal contracts in `@spinajs/principal`

- The new package `@spinajs/principal` holds `Principal`, `PrincipalRef`, `ResourceRef`, `Ceiling`, `AuthnFacts`,
  `IAuthnPrincipalStorage`, `SYSTEM`, `UNATTENDED`, `principalKey`, `sameRef` and `ceilingHash`. It has no dependencies.
- `@spinajs/authn/contracts` and `@spinajs/authz` re-export the same values. Existing imports keep working, and
  `SYSTEM` stays one object across all three import paths.
- `@spinajs/authz` no longer depends on `@spinajs/authn`. `@spinajs/authz-http` now lists it as an optional peer.
  `SseSessionEndSink` moved to the new subpath `@spinajs/authz-http/authn` and is no longer exported from the root
  entry. `AuthzHttpAuthnBootstrapper` loads that subpath when authn is installed.
- How to run authz without authn: `docs/authz/14-installing-without-authn.md`.
# Release notes — authz: keyset pagination and the fs_acl path index

## New behavior

- The admin lists page by cursor as well as by offset. `AuthzAdmin.list` takes `page: { limit, after }`
  for assignments, links, rules and holders, and answers `{ items, total, next? }`. `next` is set when
  more rows follow a first or `after` page and is absent on the last page. A page read with `offset`
  works as before and gets no `next`. The RBAC stores read the rows behind the cursor in
  `(created_at, id)` order instead of skipping `offset` rows, so a deep page costs what the first one does;
  `total` is still counted for every page. Holders page by subject key.
- `GET /authz/assignments`, `/holders`, `/links` and `/rules` take `after`, the `next` of the previous
  page. It replaces `offset`; both together, an empty `after` and an `after` on `/authz/policies` answer
  `400 invalid_query`. A cursor the store did not issue answers `400 invalid_page`. See
  `docs/authz-http-admin/01-admin-routes.md`.
- A custom `AuthzAdminReader` that cannot page by cursor needs no change: it ignores `after` and returns
  no `next`. A custom store behind the RBAC reader may return `next` from `find`.

## Before you upgrade

- Run the new `@spinajs/authz-fs` migration `AuthzFsAclPathIndex_2026_10_21_00_00_00`. It adds the index
  `fs_acl_fs_path` on `(fs, path)`, which the prefix reads of `deleteTree` and `moveTree` use. It creates
  an index only; the `fs_acl` table and its rows are untouched. `moveTree` still rewrites the moved rows
  one by one in a transaction.
# Release notes — authn: IPv6 throttle keys by prefix

## New behavior

- The login throttle keys the `ip`, `account-ip` and per-request `account` rows of an IPv6 client by its
  network (`2001:db8::/64`), not its address, so one client with a whole /64 cannot reset its backoff by
  changing address. `authn.throttle.ipv6Prefix` sets the prefix length (16 to 128, default 64). IPv4 and
  IPv4-mapped addresses are keyed whole; audit events and `ClientIp` keep the full address.

# Release notes — authn: no per-request writes on the token and key path

## New behavior

- `DefaultAuthnService` no longer waits for the audit sinks on a successful `token.use` or `key.use`:
  it publishes them with the new `AuthnAudit.publishDetached`. Failure events are still awaited.
  `AuthnAudit.settled()` resolves when the detached deliveries have settled; `AuthnAudit.dispose()`
  awaits it. A test that reads a sink right after a token or key success should `await audit.settled()`.
- `PeekableThrottle.peek` resolves the new `PeekVerdict`: an allowed peek carries `clean`. When no live
  throttle row holds the keys, a token or key success skips `succeed`, so a credential with no failures
  on record writes nothing to the throttle. `DbThrottleStore.peek` stays one `SELECT`. A custom
  `PeekableThrottle` must return `clean`; `false` keeps the old behaviour.

---

# Release notes — SpinaJS 3.0.0: authentication and authorization

> 3.0 splits `@spinajs/rbac` into three families: identity (`@spinajs/users*`), authentication
> (`@spinajs/authn*`) and authorization (`@spinajs/authz*`). There is no compatibility mode, no
> re-export shim and no 2.x patch. How to move an app: `docs/authz/migration-guide.md`. Overviews:
> `docs/authz/README.md`, `docs/authn/README.md`, `docs/authn-oidc/README.md`.

## Unreleased: email address verification

Not breaking: the new field is optional, the login switch is off and the routes need a `PasswordService` that offers
verification.

- **`@spinajs/authn`.** `IdentityStatus.addressVerified` (undefined: the store does not track it), the
  `IdentityAddressVerifier` contract, the `unverified_address` failure, the audit types `address.verify.request` and
  `address.verify`, and the optional `PasswordService.requestVerification()` and `redeemVerification()`. With
  `authn.login.requireVerifiedAddress: true`, a login method whose credentials verify answers `unverified_address`
  while the store reports the address unverified.
- **`@spinajs/authn-local`.** `LocalPasswordService` mails a single-use secret of purpose `verify` through the authn
  mail pipeline (`authn.local.verify.ttlSeconds`, default one day; `authn.local.verify.url`) and redeems it once.
- **`@spinajs/users`.** Migration `UsersAddressVerified_2026_10_21_00_00_00` adds `users.EmailVerifiedAt`.
  `UserIdentityStore.status()` reports `addressVerified`, `UserAddressVerifier` stores it, and redeeming an invite marks
  the address verified.
- **`@spinajs/email`.** The built-in `authn/verify.mjml` template, subject `Confirm your email address`
  (`email.password.verify.*`).
- **`@spinajs/authn-http`.** `POST /auth/verify/request` (a session, 202) and `POST /auth/verify` with `{ secret }`
  (anonymous, 200 or 400 `invalid_secret`).

Docs: `docs/authn-local/14-address-verification.md`, `docs/authn-http/21-verification-routes.md`.

## Unreleased: queued authn mails and MJML templates

**Breaking for deployments.** Reset and invite mails of `@spinajs/authn-local` are now delivered from a queue by
default, and rendered from MJML templates.

- **Queue delivery (`authn.local.mail.delivery`, default `'queue'`).** `requestReset()`, `invite()` and `expire()`
  dispatch an `AuthnMailRequest`. With `@spinajs/users`, it becomes an `AuthnMailJob` (`@spinajs/authn-local/queue`)
  that holds only the identity, the purpose, the lifetime, the request time and the language: the job issues the
  secret and sends with `EmailService.send()` when it runs (SR-09). A retry issues a fresh secret and voids the older
  one; a job older than its lifetime is dropped. Production needs a real queue connection for `AuthnMailJob`
  (`queue.routing.AuthnMailJob`, shipped as the black-hole connection `authn-mail`) and a running consumer: outside
  development and test, building the `PasswordService` fails with `InvalidOption` when the route reaches a missing
  connection or a `BlackHoleQueueClient`. `'inline'` keeps delivering in the process, after the answer.
- **`invite()` no longer waits for the mail**, and a mailer error no longer reaches its caller.
- **No address, no secret.** A mail for an identity without an email address is not sent and issues nothing.
- **MJML templates.** `EmailPasswordMailer` always sends the template of `email.password.<purpose>.template`, which
  defaults to the built-in `authn/reset.mjml` and `authn/invite.mjml` (filesystem `email-builtin-templates`, shipped in
  `@spinajs/email` under `lib/templates`). The plain-text body is gone. A template must be an `.mjml` file, or boot
  fails; set the key to your own file to replace one mail. `@spinajs/email` now depends on `@spinajs/templates-mjml`
  and registers `MjmlRenderer`.
- **Template model.** New: `ActionUrl` (the link, `ResetUrl` stays as an alias), `AppName`
  (`email.password.appName`, default `app.name`) and `Subject`.

Docs: `docs/authn-local/13-mail-delivery.md`, `docs/email/08-password-mailer.md`.
## New: WebAuthn and passkeys (`@spinajs/authn-webauthn`)

- New package `@spinajs/authn-webauthn` on `@simplewebauthn/server`: passkey login (`PasskeyStrategy`,
  strategy `passkey`, credential kind `webauthn`), a WebAuthn second factor (`WebAuthnMfaStep`, step
  `webauthn`) and passkey management (`WebAuthnPasskeyService`). `import '@spinajs/authn-webauthn/db'`
  adds the ORM stores and the `AuthnWebauthn_2026_10_21_00_00_00` migration (tables
  `authn_webauthn_credential`, `authn_webauthn_challenge`). Configuration: `authn.webauthn.*`.
- A passkey login with user verification is `aal2`, without it `aal1`. `StrategyOutcome` gains an optional
  `assurance`, which `DefaultAuthnService` writes into the session facts (default `aal1`).
- `@spinajs/authn/contracts`: new `PasskeyService` contract; new audit event types `passkey.register` and
  `passkey.remove`.
- `@spinajs/authn-http`: `POST /auth/passkeys/challenge`, `POST /auth/passkeys/login`, `POST /user/passkeys/options`,
  `POST /user/passkeys`, `GET /user/passkeys`, `DELETE /user/passkeys/:id`, off (404) until a `PasskeyService` is
  registered and a strategy takes `webauthn` credentials.
- `@spinajs/authn-testing`: `SoftAuthenticator`, the `webauthn` port, passkey route builders and behaviour rule A33.

Docs: `docs/authn-webauthn/README.md`.
## 3.0.3

Fixes only: no 3.0.2 API, config key or HTTP answer changes.

- **Fix: a user seeded by a boot migration deadlocked the boot.** A migration whose `data()` called users' `create()`
  waited for the `Orm` resolve that runs it: authn-token's `DbTokenService` and `UsersTableTokenOwnerResolver`
  injected the `Orm`, and the users stores awaited `DI.resolve(Orm)`. They now await `ormReady()` per call, which
  does not wait for an ORM that has created its connections. The token cli commands inject the `Orm` instead, so
  resolving one still boots it.
- **Fix: configuration rows were written unconverted.** The ORM attaches a `@DbConfigValue` converter only to a class
  registered in DI, and `DbConfigValueConverter` was not. An instance update of a `DbConfig` row (the exposed-option
  sync, the configuration panel's write) sent `Value` and `Default` raw: MySQL failed with `Truncated incorrect DOUBLE
  value` on `json` and `manyOf` options, and model reads (the watch poll) returned the stored text. The converter now
  registers itself when the package loads; the workaround `DI.register(DbConfigValueConverter).asSelf()` can go.
- **Fix: an app with an invalid configuration exited with 0.** `LogBotstrapper`'s `uncaughtException` and
  `unhandledRejection` handlers log and keep the process running, which also stopped Node from exiting with 1: a
  `Configuration` refused at boot (awaited at the top level, or in a boot promise nothing catches) ended the process
  with 0. Both handlers now set `process.exitCode = 1`; they still do not exit. In `@spinajs/di`, a dependency that
  throws while another one's async resolve is pending no longer leaves that rejection unhandled.

## 3.0.2

Additive: no 3.0.1 API, config key or HTTP answer changes, and each new behaviour is off until configured.

- **Initial active role.** New `SessionStartHook` contract (`@spinajs/authn/contracts`): authn-http asks the hooks once
  a login or an MFA completion has issued the active session, and the first ceiling one answers becomes the session's
  `ActiveRole`. `@spinajs/users` ships `OrderedActiveRoleHook`, driven by the new
  `authz.principals.roleSwitch.initial: { order: [...] }`: a session starts on the first listed role the user holds,
  as 2.x activated the first role. Unset or `null`: every held role, as in 3.0.1.
- **Pending answers tell verify from enrol.** The pending login answer and the pending `GET /auth` answer gain
  `MfaEnrol`, the steps of `MfaRequired` the identity must enrol (`POST /user/mfa`) before it can verify them.
- **Logout keeps the storage when asked.** New `authn.http.logout.clearSiteData` (default
  `['cache', 'cookies', 'storage']`, the 3.0.1 header; `[]` sends no `Clear-Site-Data`).
- **OpenAPI.** The 3.0 authn routes document their request bodies, answers and error bodies (`AuthnHttpSchemaProvider`).
  http-swagger reads a new JSDoc tag, `@body {Type} description`, for a route that reads its body without a body
  route argument, and expands named types inside `oneOf`/`anyOf`/`allOf`. The operationIds do not change.
- **`authn.http.routes.prefix` is removed.** No source ever read it. `http.controllers.route.prefix` moves the authn routes.
- **Converter** (`spinajs-authz-convert`): `rbac.email.changePassword` is left out with a warning (nothing reads
  `users.email.changePassword`); `$extend` on `system` is a warning, since no 3.0 package defines `system`; a guard
  written without `privilegedPermission` is a note (authz-rbac ships `users:update`).
- **Fix: `PrincipalMiddleware` with an early `AuthzService`.** An app that resolved `AuthzService` before the http
  server listened got 500 `DI.resolve(...).catch is not a function` on every request; the root domain now boots
  either way.
- **Fix: MySQL 5.7 with `explicit_defaults_for_timestamp=OFF`** (its default). The MySQL driver now writes `NULL` for
  a nullable `TIMESTAMP` column, so `Queue_2022_10_18_01_13_00` (and `Queue_2026_07_02_00_00_00`'s `UpdatedAt`) no
  longer fail with "Invalid default value"; on MySQL 8 the DDL means the same as before.
- **Password mails carry attachments.** New `email.password.attachments` (`{ name, path, provider?, cid? }[]`): sent
  with every reset and invite mail, so a template's inline `cid:` images are no longer empty.
- **Corrected below:** what migrates (nothing: 3.0 needs an empty auth schema), `rbac.*` leftovers (ignored, not a
  boot failure), body field spellings (camelCase only), `POST /user/access/checks`, and keys and checks that do not
  exist (`authz.config.rejectLegacyKeys`, `authz.abac.scopeResiduals`, `authz.orm.allowJit`, a PostgreSQL JIT check,
  `@OrmScope`/`@ScopeColumn`).

## Upgrade now: the 2.x security findings stay open

A review of the 2.x authentication code found 3 high, 9 medium and 8 low findings (SR-01 to SR-20).
There is no 2.x patch (H34). 3.0 fixes each one, with a test that replays the 2.x attack. **SR-01, SR-02
(reset tokens and TOTP secrets readable through the metadata routes) and SR-03 (no backoff behind a
proxy) stay exploitable in released 2.x until an app upgrades.** The migration guide, section 10, says
what each fix changes for an app.

## Before the first 3.0 start

1. **Start from an empty auth schema, after a backup.** No 3.0 migration upgrades a 2.x database: none copies
   `users.Role` into `authz_assignment` or drops the column, and none carries 2.x tokens, sessions, pending
   resets or invites. The migrations create the 3.0 tables in an empty database; you move the data you keep
   yourself (migration guide, section 7).
2. **Run the converter** on the compiled config: `npx spinajs-authz-convert lib/mjs/config --out src/config
   --db rbac-facts.json` (`@spinajs/authz-convert`). It writes `authz-generated.ts`, `users-generated.ts`,
   `authn-generated.ts` and `authz-warnings.md`. Then delete every `rbac.*` key: no 3.0 package reads one, and a
   leftover key boots silently and does nothing.
3. **Set the secrets** from a secret store, never inline: `http.cookie.secret` (the public default
   fails boot), `authn.mfa.encryptionKey.secret` (when any user has 2FA, or the `totp` step is listed),
   `authn.audit.hashKey.secret` (32 characters or more), `authz.rbac.links.secret` (when you use share
   links), each OIDC provider's `clientSecret`, and optionally `authn.local.pepper.secret`.
4. **Name the env** (`APP_ENV`, `NODE_ENV` or `--env`) in every deployment. A missing env now counts as
   production for authn.
5. **Set `http.trustProxy`** behind a proxy, and list browser origins in `http.cors.origins` and, for
   cookie sessions on other origins, in `authn.http.csrf.allowedOrigins`.
6. **PostgreSQL:** version 12 or later; `ALTER ROLE <role> SET jit = off` (or per database) is advised, and
   nothing checks it.
7. **Stop every 2.x node** before the first 3.0 node starts.
8. **Apply the migrations before the first start** (`spinajs migrate-up`, or `Migration.OnStartup: true`).
   The `Orm` boot now fails when a registered model's table is missing (`db.StrictTableCheck`, default
   `true`) and names each model, table and connection. Every `@spinajs/authz*`, `users*` and `authn*`
   package you import registers its models. `db.StrictTableCheck: false` restores the lenient behaviour.
   **Migrate `default` and the `authz` connection** when `db.Aliases.authz` points elsewhere:
   `spinajs migrate-up` without `--connection`, or `Migration.OnStartup` on both connections.
9. **Check stored datetimes.** 3.0 writes and reads every datetime as a UTC instant: PostgreSQL sessions
   run with `TimeZone=UTC`, MySQL with `time_zone = '+00:00'`, MSSQL with `useUTC`, and new columns are
   zone-aware (ORM section below). 2.x wrote the local wall clock without an offset: SQLite text, PostgreSQL
   `timestamp`, MySQL `DATETIME`. Unless every 2.x process ran with `TZ=UTC`, 3.0 reads those rows shifted
   by the zone's offset at the time they were written. On SQLite, old `yyyy-MM-dd HH:mm:ss` rows and new
   `yyyy-MM-ddTHH:mm:ss.SSSZ` rows compare and sort wrongly as text (a session's expiry, for example) until
   the old rows are rewritten. Nothing migrates them for you: confirm that 2.x ran with `TZ=UTC`, or rewrite
   the datetime columns before the first start (shift the values to UTC; on SQLite, write them as ISO 8601
   with `Z`).

## Also in 3.0 (merged from 2.0.550 to 2.0.557)

- New `@spinajs/scheduler` and `@spinajs/scheduler-http`. The HTTP API checks `scheduler:read`, `scheduler:run`
  and `scheduler:manage` with `@Access`.
- `OrmMutex`: one atomic acquire, `ttl` and `renew()`, a per-process default tenant (`threading.mutex.tenant`
  overrides it), and expiry on the database clock. `@Task` releases its lock, renews it every `lockTtl / 3` and
  excludes overlapping runs in one process.
- Queue: a per-route `maxRetries` default for jobs without `RetryCount` (AMQP and STOMP). STOMP: configurable
  prefetch, a client id suffix (`QUEUE_INSTANCE_ID`), and ActiveMQ Classic 6 delivery fixes.
- ORM: `save()` across connections on one server, junction data on many-to-many `save()`, `clone()`, and
  `DEFAULT` for an unset column whose default is a server expression.
- PostgreSQL: `DATE` reads as UTC midnight, idle client errors no longer crash the process, column defaults are
  parsed.
- HTTP: `BufferResponse`; a policy refusal (403) wins over a missing credential (401) from another group;
  `SseStream` closes when the client left before open.

## Outbound webhook sinks

- `authn.webhooks`: `WebhookAuthnEventSink` of `@spinajs/authn-http` POSTs each audit event to the listed URLs, optionally
  filtered by event type, with `Spinajs-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. Secrets are
  configuration references. A failed delivery is logged and dropped. Off until an entry is configured.
- `authz.http.webhooks`: `WebhookChangeSink` of `@spinajs/authz-http` POSTs `{ kind, domain, tags, at }` per `ChangeBus`
  publish; start it with `start(bus)` once the domain has booted. See `docs/authn-http/20-webhooks.md`.

## BREAKING CHANGES

### Packages

| 2.x package | 3.0 packages |
|---|---|
| `@spinajs/rbac` | `@spinajs/users`, `@spinajs/authn-local`, `@spinajs/authn-session`, `@spinajs/authz-rbac` |
| `@spinajs/rbac-http` | `@spinajs/authn-http` (and `@spinajs/authz-http`) |
| `@spinajs/rbac-http-user` | `@spinajs/authn-http`, `@spinajs/authn-totp`, `@spinajs/users-http` |
| `@spinajs/rbac-http-admin` | `@spinajs/users-http`, `@spinajs/authn-http`, `@spinajs/authz-http-admin` |
| `@spinajs/rbac-http-token` | `@spinajs/authn-token`, `@spinajs/authn-http` |
| `@spinajs/session-provider-db`, `-redis`, `-dynamodb` | same names, on the `authn-session` contract |
| `@spinajs/orm-api` | removed, no replacement (H5) |

- New: `authn` (core), `authn-orm`, `authn-keys`, `authn-oidc`, `authz`, `authz-abac`, `authz-orm`,
  `authz-http`, `authz-queue`, `authz-fs`, the test kits `authz-testing` and `authn-testing`, the
  converter `authz-convert`, and `http-socket-common`.
- The five `rbac*` names get `npm deprecate` pointers at `3.0.0` final and nothing else (H25).
- `@spinajs/eslint-plugin-authz` needs ESLint 9 or 10 and a flat config: add `authz.configs.recommended`
  (a flat config object). `plugin:@spinajs/authz/recommended` and `.eslintrc` are gone.
- Table names and migration class names do not change (`users`, `users_metadata`, `user_sessions`,
  `rbac_access_tokens`, `RBACInitial_2022_06_28_01_13_00`).
- **Import these in the app entry**, before `Controllers` or `HttpServer` resolve; no other package
  loads them for you: `@spinajs/users` (identity store, principal factory and the authz-backed hooks;
  without it `AuthnService` fails boot), `@spinajs/authn-http` (when only the controller scan loads it,
  it comes too late and no request is authenticated), `@spinajs/authn-totp` for TOTP and the
  `/user/mfa` routes (`authn-http` no longer loads it), and `@spinajs/authz-orm`, `authz-queue`,
  `authz-fs` and `authn-oidc` when used.
- **The app wires the RBAC and ABAC models**: `registerRbac(DI.RootContainer, configuration)` from
  `@spinajs/authz-rbac` (it also registers the share-link `LinkResolver`); for ABAC, register
  `new AbacModel()` and its `AbacContributor`. See `docs/authz/README.md`, "Wiring the models".
- Build from source: run `npm run clean` after pulling. An incremental build keeps old 2.x controllers
  and config modules in `lib/`, which the loader and the controller scan would pick up.

### Configuration

- **`rbac.*` is not read.** No package reads or ships a `rbac.*` key, and nothing checks for one: a leftover key
  boots silently and does nothing. There is no `authz.config.rejectLegacyKeys`. Run the converter, then delete the
  keys.
- authn: 2.x configuration keys are no longer detected; `authn.config` is removed.
- **The role switch key moved.** `rbac.roleSwitch.requirePassword` is not read, not even as a fallback.
  Set `authz.principals.roleSwitch.requirePassword` to the roles a switch asks the password for; unset,
  every role asks for it.
- `authz.impersonation.protectedRoles` defaults to `['admin']`. 2.x protected `system` by default, and
  the converter carries that only when your config set the key: otherwise set it yourself, or `system`
  loses its protection. `rbac.admin.roleGuard.*` is
  `authz.admin.guard.*`; `rbac.token.rolePolicy` is `authz.token.rolePolicy` (a `TokenRolePolicy`,
  synchronous); `rbac.password.blockAfterAttempts` and `lockoutTime` are gone (backoff, below).
- **Config errors.** Every package checks its keys against a JSON schema registered at import. A value
  the schema refuses fails boot with `InvalidConfiguration`, whose `violations[]` carry the full `path`,
  the `schema` and a `message`; no value is printed. Some floors that guard a value the schema never saw
  still throw `InvalidOption`.
- `authn.throttle.service` may stay unset: the core takes the only registered throttle, or the only one
  besides `MemoryAuthnThrottle` (so importing `authn-orm` selects `DbAuthnThrottle`). Two or more
  besides the memory one need the key.
- **JIT and email linking need two switches**: the global `authn.linking.jit` / `byVerifiedEmail`, and
  the strategy's own (an OIDC provider's `linking.*`, a JWT issuer's `linking.jit`). All default off.
- `http.trustProxy` is read by `RealIp` and by authn-http's `ClientIp` (`authn.http.trustProxy` wins
  for authn): a hop count, or addresses, CIDRs and `loopback`, `linklocal`, `uniquelocal`. `true` means
  one hop, never "trust all". A trusted proxy must overwrite `X-Forwarded-For`, `-Proto` and `-Host`.
- `authn.audit` has no `sinks` key (it fails boot): every registered `AuthnEventSink` gets every event.
  Sinks get each event concurrently, each bounded by `authn.audit.sinkTimeoutMs`, so a sink must not
  rely on the order of the others. **`authn.audit.sampleUse` fails boot**: every `token.use` and
  `key.use` success is published, none is sampled.
- `authn.impersonation.clockSkewSeconds` (0 to 300, default 30) is new: how far an impersonation's start
  may lie ahead of now or before the login. A value set at runtime past the schema that is not a finite
  number of 0 or more ends the impersonation.
- `authz.queue.stampedInitiatorWarning`, `authz.http.admin.domain`,
  `authz.fsAcl.connection`, `authz.fsAcl.relations`, `fs.middlewareTimeoutMs`, `telemetry.auth.permissions.*`,
  `telemetry.auth.domain` and `telemetry.auth.skipInDevelopment` are new.
- **The authz tables live on the ORM connection alias `authz`.** Map it to a connection with `db.Aliases.authz`;
  it defaults to `default`. authz-fs's `fs_acl` keeps its own key, `authz.fsAcl.connection`. These keys are
  removed and fail boot with a message that names the alias to set: `authz.rbac.connection`,
  `authz.admin.connection` and `authz.<model>.connection` of an ABAC model (`authz.abac.connection`).
- `authz.rbac.maxPlanSubjects` is no longer read: a list term carries every subject. A value left set logs
  one warning.
- `db.StrictTableCheck` (default `true`) is new: the `Orm` boot fails when a registered model's table is
  missing (step 8 above).

### Authorization

- **Union of roles (H1).** A user with several roles gets the grants of all of them; a role switch only
  narrows (`ceiling.roles`). List users with several roles before the data migration.
- **Unattended work is denied (H2).** CLI commands, cron jobs, queue handlers, `@Task` bodies, sockets
  without a user and config polling have no principal: every check denies them, and a query on a scoped
  model throws `AccessDenied`. Wrap them in `authz().runAs(SYSTEM, reason, fn)`, or give a job
  `@Job({ runAs: 'initiator' | 'system' })`. The ORM guard for an unattended multi-row select throws only under
  the `test` env and warns under `development`; in any other env, or with none, it is off, so production does not
  block such a select (`guardMode`, `authz-orm`).
- **Checks.** `@Access('X:read')` replaces `@Resource` + `@Permission` and `RbacPolicy`; class and route
  `@Access` combine with AND. `authz().can`/`assert`/`check` replace `user.can*` and
  `checkUserPermission`. `GET /grants` and `/user/grants` are gone; `GET /user/access` and
  `POST /user/access/checks` replace them, `GET /authz/holders` (`authz-http-admin`) lists who holds a
  permission at a scope, and login, MFA, role switch, impersonation and whoami answers
  carry `Access`.
- **ORM.** The 2.x `@OrmResource` scoping is gone: a model without `@AccessResource` (`authz-orm`) is not
  scoped at all. `@OrmPermission` policies have no decorator of their own (`@OrmScope` and `@ScopeColumn` are not
  exported): express them as relations (`@Owner`, `@Relation`) or as role assignments on the rows. Register
  `@AccessResource` models
  before the authz domain boots; a type registered later makes every check on it throw until the
  domain boots again.
- **`users.Role` is dropped.** Read roles through `RbacService.rolesOf` or `authz_assignment`.
- **`AuthzAdmin` is the only write path** for assignments, rules, links, policies and scope attributes
  (H22). Stores have no public write methods. `DbAuthzAdminBackend` runs each batch in one transaction.
- **Rules in SQL (B44).** RBAC rules compile into list queries. Boot rule 11 refuses, on types whose
  lists run in SQL, a grant pattern that is a glob SQL cannot express (more than a fixed prefix and one
  trailing `*` or `**`) and a config rule whose `resource.*` read SQL can only treat as unknown. A config
  that booted on earlier builds may fail here; the message names the rule or grant.
- **Token roles never exceed the owner's (B24, B07).** The 2.x grant-subset check is gone; a role the
  owner lacks grants nothing.
- An intersect agent's row checks narrow to its delegate's list (reason `delegate`).
- RBAC field sets: conditional grants with the same condition are one group, unioned inside and
  intersected across groups (RFC C3-1). A custom `FieldRule` gets one conditional entry per group.
- `/authz/*` admin routes: an app with `@spinajs/authz-http-admin` installed serves them
  (`POST /authz/commands`, `/authz/assignments`, `/authz/links`, `/authz/rules`, `/authz/policies`,
  `/authz/scopes/:type/:id/attributes`). They check only that the caller is signed in; `AuthzAdmin`
  checks the rest.
- `GET /authz/explain` exists only when `authz.http.explainRoute.enabled` is `true`, and never in
  production.
- 2.x `UserRoleGranted` / `UserRoleRevoked` queue events are gone. `RoleAssigned` / `RoleRevoked` go to
  `AuthzEventSink`s; only `LogAuthzEventSink` ships, so register your own sink to put them on a queue.
- Swagger shows `x-authz-permission` and `x-authz-resource` instead of `x-rbac-*`.
- **Lists build ORM conditions, not SQL text.** A custom plan term extends `PlanTermCompiler` (authz-orm)
  and adds conditions to a where builder; `PlanTermSql`, `SqlRowContext` and `SqlFragment` (authz) are
  gone. In authz-orm, `renderPlan` is `planFilter`, `rowContext` is `planRow`, `withinSql` is
  `applyWithin`, `RelationOwnerSql` / `RelationSelfSql` are `RelationOwnerTerm` / `RelationSelfTerm`,
  and `dialectOf`, `castText`, `quoterOf`, `SqlDialect` and `storesConnection` are removed. In authz-rbac,
  `RbacAssignmentSql` / `rbacAssignmentSql` are `RbacAssignmentTerm` / `applyRbacAssignment`, and
  `sqliteDateTime` is removed.
- **Stores take no connection options.** `DbPolicyStore` and `DbScopeAttributeStore` have no constructor
  arguments (the `driver` argument and the `DbScopeAttributeStoreOptions` type are gone): they read through ORM
  models on the `authz` alias. Also removed: `policyToRow` (now `policyToRecord`, and `rowToPolicy` is
  `recordToPolicy`) from authz-abac and `parseAttributeLeaf` from authz.

### Authentication

- **No lockout (H31, A06).** Accounts are never locked. Failed attempts back off per account and per IP,
  up to a cap (`authn.throttle.*`). Interactive attempts count before they are verified; per-request
  credentials (tokens, keys) count failures only, keyed by credential and IP.
- **Memory throttle on `KeyedBackoff`.** `MemoryAuthnThrottle` keeps the same behaviour with one
  `FlowLimiter` per flow, resolved through DI; register a `FlowLimiter` subclass to replace it (keep the
  `(flow, options)` constructor, and declare `@NewInstance()` on a subclass with any DI decorator). New keys
  `authn.throttle.memory.sweepBatch` (8), `authn.throttle.memory.fullRetrySeconds` (60) and
  `authn.throttle.memory.holdOffMs` (1000); an unknown key there fails boot. `ThrottleRow` and `ThrottleTable`
  are no longer exported; for `MemoryAuthnThrottle` subclasses, the protected `tables` and `sweepBatch` give way
  to `limiter(flow)`. `MemoryAuthnThrottle` resolves `FlowLimiter` from DI on first use and throws
  `InvalidOperation` on a bad registration. `DbAuthnThrottle`: see the next item. New exports: `DEFAULT_MEMORY_THROTTLE`,
  `MemoryThrottleConfig`, and `ThrottleConfig.memory`.
  Guide: `packages/authn/src/throttle/README.md`.
- **One throttle base, two stores.** `StoreAuthnThrottle` (also at `@spinajs/authn/store-throttle`, which registers
  nothing in DI) holds the flow rules and the util `Throttle`; `MemoryAuthnThrottle` and `DbAuthnThrottle` only
  supply params, a `ThrottleStore` and key ids, and a new store (Redis, say) is a subclass. Behaviour, config keys
  and `authn_throttle` rows are unchanged. For subclasses of `DbAuthnThrottle`, the protected `claimKey`,
  `writeLive`, `insertOrTakeStale` and `undo` moved to `DbThrottleStore`; override `createStore(options)` to
  replace it (it is a documented protected seam). `@spinajs/authn-orm` now depends on `@spinajs/util` and exports
  `DbThrottleStore` and `DbThrottleStoreOptions`. Other changes for subclasses: `attempt`, `peek` and `succeed` of both
  throttles are inherited from `StoreAuthnThrottle`; `MemoryAuthnThrottle.keyId` no longer validates the value (the
  `Throttle` does, before calling it); the periodic purge in `DbAuthnThrottle.attempt` calls `DbThrottleStore.purge`,
  not the overridable `DbAuthnThrottle.purge`; `DbAuthnThrottle` rejects an unknown flow before `init()`.
- **A missing env means production (SR-16).** With no `--env`, `APP_ENV` or `NODE_ENV`, authn uses the
  strict secret checks, a `Secure` `__Host-` cookie and https-only OIDC URLs, and warns.
- **Session cookie `__Host-ssid`** outside development and test, with `Secure`. Every 2.x session is
  logged out at the upgrade; clients that hard-code `ssid` break. For local http, name the
  env (`APP_ENV=development`). The cookie is a browser-session
  cookie; timeouts are enforced on the server. Session ids are stored hashed.
- **CORS (A31, H33).** An empty or absent `http.cors.origins` sends no CORS headers (2.x reflected every
  origin with credentials). Entries must be exact origins; a path, query, user info or wildcard host
  fails boot. `*` never comes with credentials. `Forwarded` and `X-Forwarded-*` are never allowed
  request headers.
- **CSRF origin guard (A22)**, on by default: a request with an unsafe method that carries the session
  cookie needs its own or a listed `Origin` (or, without one, `Sec-Fetch-Site: same-origin`), else 403
  `E_CSRF_ORIGIN`. `Origin: null` is refused. Behind a TLS proxy set `http.trustProxy` or list the
  public origin in `authn.http.csrf.allowedOrigins`, or every cookie write gets 403. `@spinajs/http`
  now sends `Referrer-Policy: strict-origin-when-cross-origin`; an app with its own helmet must not use
  `no-referrer`.
- **Passwords (A03, A04).** argon2id at the library defaults (64 MiB, t=3, p=4), pinned by a test; no
  cost keys. 8 to 128 code points, never trimmed. A login rehashes old hashes.
- **A password change keeps API tokens (A30)**, ends the identity's other sessions and rotates the
  current one. A reset, an admin password reset and an admin expiry revoke tokens
  (`authn.local.reset.revokeTokens`).
- **Resets, invites and tokens do not carry over.** 3.0 starts from an empty database: a link mailed by 2.x
  stops working (the user asks for a new one), and every 2.x API token is gone.
- **Tokens.** Every token has an expiry, at most `authn.token.maxTtlDays` (90). Minting needs fresh auth. A
  token length below 32 or an empty prefix fails boot. A bearer or `x-api-key` value without the token prefix is ignored, so tokens issued
  under another prefix stop working. The CLI is `authn:token-create`, `authn:token-delete`,
  `authn:token-delete-expired`.
- **MFA.** TOTP is opt-in: list `{ name: 'totp', service: 'TotpMfaStep' }` in `authn.mfa.steps`, set the
  key and import `@spinajs/authn-totp` and `@spinajs/authn-totp/db`. With the step listed, a user with 2.x
  2FA never logs in with the password alone. **A user enrolled in a factor whose step `authn.mfa.steps`
  does not list cannot log in with a password at all**: the login gets the wrong-password answer and the
  audit reason `mfa_step_not_listed` (`mfa_enrolment_mismatch` when the listed step does not see the
  enrolment), with or without `force`. This login guard needs the authn-orm stores in the process that
  serves logins (import `@spinajs/authn-orm` or `@spinajs/authn-totp/db`); it then costs one
  `authn_mfa` query per password login without a listed enrolment, and a failed query refuses the
  login. A login the MFA policy refuses keeps its throttle count. List the step before the first 3.0
  start if any user has 2.x 2FA; `authn:check-config` names each enrolled step the list lacks.
  `rbac:user-enable-2fa` is gone (it printed a secret); `authn:mfa-reset <login>` replaces it. The 2.x
  `User2Fa*` queue events are gone; listen for `mfa.enrol` and `mfa.disable` in an `AuthnEventSink`.
- **Impersonation** needs the actor at `aal2` and fresh auth by default, ends when the actor is
  revoked or loses the permit (asked again on every request), and after `maxMinutes`.
- **Hooks.** The `LogoutHandler` extension point is gone: listen for `logout` in an `AuthnEventSink`.
  `ExternalLoginHook`s run before the session is issued; a throw fails the login.
- users re-emits `UserLogged`, `UserLoginFailed`, `UserPasswordChanged`, `UserPasswordExpired`,
  `UserPasswordChangeRequest`, `UserImpersonationStarted` and `UserImpersonationEnded` on the queue. A
  redeemed invite no longer emits `UserPasswordChanged`; `create()` with a password does. `LastLoginAt`
  is no longer written. users does not verify stored emails: keep `authn.linking.byVerifiedEmail` off
  with its store.
- OIDC (`authn-oidc`) is new; 2.x had none.
- **authn needs a registered `Log` (`@spinajs/log`).** `AuthnAudit`, `DefaultAuthnService` and
  `LogAuthnAuditSink` resolve it with no console fallback; without it boot fails with the DI error.
- **A missing required neighbour fails boot with DI's generic error**, `Type X is not registered at
  container` (e.g. no `SessionIssuer`, `IdentityStore` or `PrincipalFactory`), not an authn message.
- Removed `@spinajs/authn` exports: `MfaStepRegistry` (use `steps()` of the configured `MfaPolicy`),
  `SecretStoringMfaStep` and `isSecretStoringMfaStep` (a step sets `MfaStep.storesSecrets`, RFC AT-1),
  `AuditLog`, `auditLog`, `AuthnAuditOptions`, `DEFAULT_AUDIT_SAMPLE_USE`,
  `DEFAULT_AUDIT_SINK_TIMEOUT_MS`, `MAX_AUDIT_SINK_TIMEOUT_MS`, `MIN_AUDIT_HASH_KEY_LENGTH`, the 2.x
  legacy-key exports (`AUTHN_LEGACY_KEYS`, `AuthnLegacyKey`, `AuthnLegacyKeyFinding`,
  `findAuthnLegacyKeys`, `rejectsAuthnLegacyKeys`, `authnLegacyKeysText`, `checkAuthnLegacyKeys`) and
  `LogAuthnAuditSink.out`. `authn:check-config` has no `legacy` topic. `secretStoringSteps` takes the
  map `MfaPolicy.steps()` returns instead of a container. `AuthnAudit` takes only the container;
  `LogAuthnAuditSink` takes the container in its constructor.
- **`MfaPolicy` is an `AsyncService` with an abstract `steps()`**: login, `completeMfa` and the
  enrolment routes take the steps from the configured policy. Extend `ConfiguredMfaPolicy` (as
  `DefaultMfaPolicy` does) to list `authn.mfa.steps`, once per instance at its resolve.
- **`DefaultAuthnService` resolves a `SessionIssuer` and the MFA policy at every boot**, also when only
  per-request strategies (tokens, keys) are listed: such an app must register a `SessionIssuer` too. Its
  dependencies are DI property decorators (`@Autoinject`, `@AutoinjectNamedService` with
  `MFA_POLICY_SERVICE` and `AUTHN_THROTTLE_SERVICE`, with `pickAuthnThrottle`), resolved together, so a container that registers
  its own `Configuration` must resolve it before resolving any authn service (dependencies such as `StrategyRegistry`
  read `@Config` while they resolve).
- **Services and controllers in authn*, authz* and users* take dependencies through `@Autoinject` at build**: register
  implementations before boot, a later one is not seen. A bad `authn.oidc` fails HTTP boot (`OidcController` builds
  `OidcProviders`); a CLI command whose service can't build reports `Cannot resolve command`; `StrategyRegistry`
  refuses a duplicate `authn.strategies` entry, and an unknown service is a `ServiceNotFound`.
  PrincipalSource, RoleSource, PrincipalFactory, InitiatorPrincipalFactory and PrincipalAttributeProvider implementations are
  built with their owner; resolve AuthzService per call, don't inject it.
  Instances built with `new` no longer get their dependencies (for example `UserPrincipalFactory`, `AuthzImpersonationGuard`
  without `opts.principals`, `FetchOidcHttpClient`, and `QueueChangeBus` subclasses), so build them through DI.
  A StrategyRegistry entry whose name differs from the strategy's now reports `the service has name X; the entry must match it`.
- **`SessionIssuer.revoke` and `SessionProvider.delete` resolve to a `boolean`**: true only for the call
  that ended the session, from one atomic store operation. A custom session store or issuer must return it.
  Impersonation start and stop keep their new session only when their own revoke ended the old one, so
  parallel switches on one session let exactly one through across processes, not only within one. The same
  holds for `rotate` and `elevate`: of parallel calls on one session one succeeds, the rest throw
  `InvalidOperation`, where each used to leave a live session.

### HTTP routes and answers

| 2.x | 3.0 |
|---|---|
| `GET /auth/whoami` | `GET /auth` (no `Authorized`, `Grants` or role list; `Access` instead) |
| `POST /auth/2fa/verify` | `POST /auth/mfa/verify`, `POST /auth/mfa/recovery` |
| `/user/2fa`, `/user/2fa/{enable,confirm,disable,reset}` | `GET`/`POST /user/mfa`, `/user/mfa/confirm`, `/user/mfa/disable`, `/user/mfa/recovery-codes` (no combined reset: disable, then enrol) |
| login answer `TwoFactorAuthRequired` / `TwoFactorInitRequired` | `{ MfaRequired: [...] }` |
| `GET /user/refresh` | `GET /user` (users-http's `@User()` route arg is `@CurrentUser()`) |
| `GET /user/grants`, `GET /grants` | `GET /user/access` |
| `PATCH /user/password` (users-http) | `PATCH /user/password` (authn-http, `PasswordService.change`) |
| `/users/security/{changePassword,password-reset-request,expire-password,reset2fa,2fa/enable,2fa/disable,unlock}` | gone; `POST /authn/admin/users/:uuid/password-reset`, `/mfa-reset`, `DELETE .../sessions`, `DELETE .../tokens` |
| `DELETE /users/security/sessions/:uuid` | `DELETE /authn/admin/users/:uuid/sessions` |
| `/users/role/add`, `/users/role/revoke` | gone; `POST /authz/assignments`, `DELETE /authz/assignments/:id` (`authz-http-admin`) |
| `GET /user/tokens/roles`, `/profiles` (rbac-http-token) | the same paths in users-http |
| `GET jobs/v1/:jobId/status` for an unknown id: 200 `queued` | 404, as for a job the caller may not read |
| — | `/user/keys`, `POST /auth/keys/challenge`, `POST /auth/keys/login`, `/auth/oidc/:provider/*` |

- **Body fields.** Login `login` (2.x `Email`) and `password` (`Password`); role switch `role`
  (`Role`); impersonation `target` (`TargetUuid`); password reset `login`, `secret` (`Token`),
  `password`, `confirmPassword`, `oldPassword`. Only these camelCase names are read: a 2.x PascalCase field is
  ignored, so an unchanged 2.x client's login fails. Inline re-authentication sends `reauthPassword`.
- **Error bodies.** Every authentication failure (login, MFA, re-auth, reset redemption, key login,
  and OIDC for a client that is not a browser navigation) is 401
  `{ error: { code: 'E_AUTH_FAILED', ... } }`; a throttled login, MFA step or reset redemption adds
  `Retry-After` (a throttled re-authentication does not). An OIDC browser navigation gets a 303 to the
  failure page instead. The CSRF guard answers 403 `{ error: { code: 'E_CSRF_ORIGIN', ... } }`. authn-http policies answer
  `{ error: '<code>' }` (`unauthenticated`, `fresh_auth_required`, `mfa_required`, `session_required`,
  `impersonating`, `role_not_held`, ...). `@Access` answers 403 `{ error: 'forbidden', permission,
  resource, reason }`.
- A failed reset redemption is 401 with the login failure body (2.x: 400 `E_RESET_TOKEN_INVALID`). A
  throttled reset request is 429 `{ error: 'throttled' }` with `Retry-After`.
- Token routes: the list is a bare array of `{ Uuid, Name, Kind, Roles, Profile, Scope, CreatedAt,
  ExpiresAt, LastUsedAt, LastUsedIp, Expired }`; create needs `expiresAt` and answers
  `{ Token, Plaintext }` once; 400 `invalid_*` codes replace `E_TOKEN_ROLE_NOT_ALLOWED`; 404
  `token_not_found` replaces `E_TOKEN_NOT_FOUND`.
- Each authn-http route group answers 404 `not_found` until its service is registered (password,
  MFA, tokens, keys, credential admin); 2.x answered 403 `E_2FA_SYSTEM_DISABLED` for MFA.
- users-http: admin routes sit on `@Access('users:<action>')`; deactivate, ban and delete need fresh
  auth and the credential admin guard (`users:credentials`); a changed `Email` or `Login` needs fresh
  auth; `GET /users/roles` answers by a dry run through `AuthzAdmin`; `Role` filters but does not sort;
  `POST /users` may answer `Incomplete: { resendInvite }`; metadata lists sort by `Id`, `Key` or `Type`
  only. `AccountGuard` replaces `rbac.admin.roleGuard`. The full list: `packages/users-http/README.md`.
- Answers that carry a secret (`POST /user/tokens`, recovery codes, `POST /authz/links`, ...) send
  `Cache-Control: no-store`.
- The admin routes can move to their own prefix, so a reverse proxy can fence them off:
  `authn.http.admin.basePath` (credential admin, default `authn/admin/users`) and
  `authz.http.admin.basePath` (authz admin, default `authz`). Both are unset by default, so no path
  changes. They rest on `@BasePath({ config, default })` in `@spinajs/http`. A controller without a
  key is moved by subclassing it with its own `@BasePath` and `DI.register(Mine).as(Theirs)`; see
  `docs/http/02-controllers-and-routing.md`.
- **Login CSRF.** `CsrfOriginGuard` also checks `POST /auth/login`, `/auth/password/reset-request`,
  `/auth/password/reset`, `/auth/keys/login`, `/auth/mfa/verify` and `/auth/mfa/recovery` without a
  session cookie (`authn.http.csrf.unauthenticatedRoutes`, matched after `http.controllers.route.prefix`).
  A browser post from another origin gets 403 `E_CSRF_ORIGIN`; a client that sends neither `Origin` nor
  `Sec-Fetch-Site` still passes. A cross-site form that logged in is the only thing that stops working.

### Databases

- **PostgreSQL `jit = off`** for the app's role or database (or `PGOPTIONS='-c jit=off'`) is advised. Nothing
  checks it: authz-orm does not refuse a connection with JIT on, and there is no `authz.orm.allowJit` key.
- **PostgreSQL 12 or SQLite 3.35 at the least** for lists over stored rules (`WITH … AS MATERIALIZED`).
  On SQLite such lists are slow; they suit tests and small tables.
- **On PostgreSQL a list with RBAC rules mostly works the rules out once per class of rows** (rows that
  share their scope path and rule inputs), not once per row. Each such term reads the whole model table
  once per statement, also the rows the app's own WHERE drops, so its cost grows with the table. SQLite
  keeps the per-row form, and so does PostgreSQL in a few cases (a config threshold reading
  `resource.*`, a path column without an id mode). **A stored rule whose definition PostgreSQL
  cannot parse now fails every list of that model**, not only the lists that reach the rule.
- Speed (release gate 7, open while its limits are reviewed): on PostgreSQL with `jit = off`, the canvas
  file list over 1,000 files takes 90 to 182 ms (p50) and a 50-row page 90 to 128 ms. Numbers and
  method: `packages/authz-rbac/bench/RESULTS.md`.
- New tables: `authz_assignment`, `authz_rule`, `authz_rule_subject`, `authz_link`, `authz_version`,
  `authz_policy`, `authz_scope_attribute`, `authz_scope_attribute_version`, `authz_admin_idempotency`, `authz_audit` (optional),
  `fs_acl` (authz-fs file rights and owners), `authn_identity`, `authn_throttle`, `authn_audit`, `authn_secret`,
  `authn_mfa`, `authn_recovery_code`, `authn_nonce`, `authn_key`. The data migration moves TOTP
  secrets, resets and invites out of `users_metadata`, widens `user_sessions.SessionId` and drops
  `users.Role`. Section 7 of the migration guide has every migration and its checks.
- MySQL and MSSQL default collations ignore case: give identity, subject, role and hash columns a binary
  collation. MSSQL cannot create the composite keys of `authz_scope_attribute` and
  `authz_admin_idempotency` yet.
- `fs_acl` compares `fs` and `path` byte for byte (binary collation) and keys its unique index on `path_hash`, the
  sha256 of the normalised path, so the key fits MySQL's and MSSQL's index limits with 512-character paths.
- `@spinajs/orm` quotes join keys, MSSQL aliases, `ORDER BY` and `MERGE` columns and recursive CTE
  column lists with the driver's quoter.

### ORM (`@spinajs/orm` and its drivers)

- **Datetimes are UTC instants** (step 9 above). `toJSON()` and `dehydrate()` emit ISO 8601 in UTC with
  `Z` (`2026-10-19T12:00:00.123Z`), also for numeric columns; 2.x emitted SQL text in the value's own zone.
  The created, updated, soft-delete and archive timestamps use `DateTime.utc()`, and raw
  `NOW()` or `CURRENT_TIMESTAMP` now give UTC.
- **`dateTime()` and `timestamp()` create other column types**: PostgreSQL `TIMESTAMPTZ(3)` (was
  `TIMESTAMP`), MySQL `DATETIME(3)` / `TIMESTAMP(3)`, MSSQL `DATETIMEOFFSET(3)` for both (MSSQL
  `timestamp()` is no longer `rowversion`), SQLite `TEXT` as before. Existing columns are not altered.
- **Constraint errors.** `UniqueViolation` (extends `ResourceDuplicated`, not `OrmException`) and
  `ConstraintViolation` (an `OrmException` with `kind`: `not_null`, `check`, `foreign_key` or `other`) are
  thrown by every driver. On SQLite a NOT NULL, CHECK or foreign key failure is no longer
  `ResourceDuplicated`. On PostgreSQL, MySQL and MSSQL a duplicate was an `OrmException`, so
  `catch (e) { if (e instanceof OrmException) … }` no longer catches it. MSSQL errors are wrapped: the
  driver's error is at `err.inner` (`err.inner.number`).
- **An update without a where clause throws `InvalidArgument`**, for static `Model.update(data)` and for
  update builders. Add `.where(true)` to update every row. Deletes are unchanged.
- `where(true)` and `where(false)` compile to `1 = 1` and `1 = 0` (were `TRUE` and `FALSE`).
- `count()` returns a number on PostgreSQL (was a bigint string such as `"5"`).
- **SQLite runs outermost transactions one at a time**, in call order (nested ones use savepoints). A
  statement on the writer outside the open transaction waits until it ends.
- **`@Json` writes `null` as SQL `NULL`** (was the text `'null'`). A static insert, query builder or
  `Model.update` that gives `null` to a NOT NULL `@Json` column now fails with a `ConstraintViolation`.
- Static `Model.update(data)` and `whereIn` values on a model column go through the column converters: a
  value you stringified yourself for a `@Json` column is stringified twice.
- `@Int64` is strict on write: only a bigint, a safe integer or a decimal integer string; anything else
  throws `InvalidArgument`.
- Attaching a sub-query that is already correlated with another query (`whereIn`, `whereNotIn`,
  `whereExist`, `whereNotExists`) throws `InvalidArgument`; attach a `clone()` of it.
- **Removed:** `MsSqlDatetimeValueConverter` (MSSQL registers orm-sql's `IsoDatetimeValueConverter`), and
  `toUtcColumn` / `fromUtcColumn` from `@spinajs/authn-orm` and `@spinajs/authn-keys` (authn-orm exports
  `readInstant`).
- **Strict table check at boot:** `db.StrictTableCheck` (default `true`), see step 8 above.
- **Configuration:** the search for package configs in ancestor `node_modules` directories stops at the
  workspace root (a directory with `pnpm-workspace.yaml`, or a `package.json` with `workspaces`).

### DI (`@spinajs/di`)

- A singleton registered in the root and first resolved through a child lives in the root, with the
  root's dependencies, and survives `child.dispose()`. A child cannot change the dependencies of such a
  singleton; register the class in the child to get its own.
- `get(Array.ofType(X))` honours `parent` and walks parents by default.
- `Array.chainOf(X)` is new: `resolve(Array.chainOf(X))` merges registrations across parent and child
  containers and also returns factory and `NewInstance` results; it may return a promise.
- `IToInject.resolveFunc` lets a property dependency build its own value from its `data` and the
  resolving container; a promise is awaited. `@AutoinjectNamedServices` is built on it.
- `@Autoinject(X, { check: true })` fails the resolve when no `X` is registered (as `resolve(X, true)`);
  `@Autoinject(X, { optional: true })` injects `undefined` then (as `resolveOptional(X)`). Without either,
  an unregistered class is still built from the type itself.
- **Child-container fallback.** When `unregister` empties a key, the key is dropped, so resolution falls
  back to the type itself or to the parent's entries. A child that unregistered its last entry used to
  resolve `Array.ofType(X)` to `[]`; it now gets the parent's list. `getRegisteredTypes` answers `null`
  when no container in the lineage holds the key any more.
- New: `resolveOptional(X)` resolves only a registered type and returns `undefined` otherwise;
  `getRegisteredNames(base)` lists the registration names of `base` across the lineage;
  `resolveNamed(base, name)` resolves one by name, nearest container first, and throws
  `ServiceNotFound` for an unknown name.

### Configuration and util (`@spinajs/configuration`, `@spinajs/util`)

- Configuration: `resolveNamedServices(container, path, type, options)` resolves the services a list
  at `path` names, keyed by `options.keyBy`; `@AutoinjectNamedServices(path, type, options)` injects
  that map when the instance is built.
  `resolveNamedService(container, path, type, options)` (options: `INamedServiceOptions`) and `@AutoinjectNamedService` resolve the one
  service the value at `path` names, with an optional default (a name, a class or a picker over the
  registered names) and duck check.
- Util: `isPlainObject`, `isNonEmptyString`, `deepFreeze` (in place; buffers and typed arrays stay
  mutable) and `frozenCopy` (a frozen copy of plain data and `Date`s; a `Map`, `Set` or class instance
  becomes a plain object).
- Util: `KeyedBackoff`, an in-memory per-key backoff table (capacity, eviction that never drops a delaying
  row, decay, `lower` to take attempts off a row), and `backoffDelayMs`. `@spinajs/authn/contracts` keeps its own `backoffDelayMs`.
- Util: `Throttle`, `ThrottleStore` and `ThrottleLower`: per-key backoff with the flow rules (gates, counted kinds,
  `lower` and `clear` on success) over pluggable storage, and `MemoryThrottleStore`, a store with one
  `KeyedBackoff` per flow. Also exported: `ThrottleKey`, `ThrottleGate`, `ThrottleFlowRules`, `ThrottleOptions`,
  `MemoryThrottleStoreOptions`, the `KeyedBackoff*` types and `DEFAULT_SWEEP_BATCH`. The util `ThrottleKey` is
  not the `ThrottleKey` of `@spinajs/authn/contracts` (that one has a narrower `kind`); alias one if you import both. "Writing a store" is in `packages/util/documentation/resilience.md`.

### Validation (`@spinajs/validation`)

Why: a 400 or a log line built from a validation error must not carry what the client sent, so a
password, a token or a reset code never comes back in a response or lands in a log.

| Removed | Use instead |
|---|---|
| `new ValidationFailed(message, errors, data, schema)` | `new ValidationFailed(message, errors, schema?)` |
| `ValidationFailed.data` | nothing: the exception keeps no value of the validated data |
| `IValidationErrorDetail.value` | `details[].field` (the JSON pointer) and `details[].params` |

- The `data` argument is gone. A JavaScript caller that still passes the old order stores `data` as the
  `schema` (which is not enumerable, so it is not serialised); the fourth argument is ignored.
- `parameter` holds sanitised copies of the AJV errors: `instancePath`, `schemaPath`, `keyword`, `params`,
  `message` and `propertyName` only. AJV's verbose `data`, `schema` and `parentSchema` are dropped.
- `schema` is not enumerable: neither a spread (`{ ...err }`) nor `JSON.stringify` carries it.
  `getExpectedSchema()` and `getFieldRequirements()` still read it.
- `toString()` prints no value, and of the schema only its `$id` (`inline schema` when it has none).
- `DataValidator`: AJV runs with `verbose: true` whatever the `validation` configuration says, and no
  error leaves the validator unsanitised. `tryValidate` and `validateSchema` return sanitised errors. A
  rule written with `$data` reports `params: { $data: '<pointer>' }` and a message that names only the
  keyword and the pointer. The `discriminator` error drops `params.tagValue`.
- New: `sanitizeError(error, schema?)` reduces one AJV error the same way.
- `@spinajs/http`: query values are redacted in HTTP log lines; a body that fails the parser's `verify`
  hook answers 400, not 500; a malformed XML body answers 400 without the parser's text.

### Email (`@spinajs/email`, `@spinajs/templates`)

- `IEmail.redact` lists secret values that the model or text carries (a reset token, a link holding it).
  Such a mail is never queued: `sendDeferred` refuses it. `EmailSent` carries no `Model` or `Content`
  for it. Errors that the service, the SMTP transport, the `email.send` and `template.render` Perf spans
  log or throw have the values replaced by `[redacted]` and no `cause` (SR-09).
- `EmailPasswordMailer` sends authn-local's reset and invite mails at once and never queues the secret.
  `@spinajs/users` registers it as the `PasswordMailer` unless the app registered its own. Config
  `email.password.{connection, from, lang, reset: { subject, template }, invite: { subject, template }}`;
  `connection` falls back to `email.defaultConnection`. Without a template it sends a plain-text mail.
  Template model: `Token`, `ResetUrl`, `ExpiresInMinutes`, `IsInvite`, `Name`, `Email`, `Purpose`.
- `@spinajs/templates`: `IRenderOptions.redact` does the same for render errors.
- **Warning:** nodemailer's `logger` / `debug` options in a connection's `options` log whole message
  bodies, secrets included. Keep them off where reset or invite mails are sent.
- `EmailService.send` reads every attachment through its filesystem (`provider`, else
  `fs.defaultProvider`) before the transport, in the caller's async context: a filesystem whose
  `authz.fs.<name>.mode` is `enforce` or `audit` checks `fs:read` as the sending principal. An unknown filesystem
  fails with `IOFail`. A
  refused read rethrows the `AccessDenied` unchanged (403 over http), is logged once, counts
  `email.send.failed`, and nothing is sent.
- `IEmailAttachement.file`: the local file the service read; the transport sends it without reading
  `path` again. A `file` the caller set is ignored. `email.attachments.check` (default `true`); `false`
  leaves the reading to the transport, as in 2.x.
- `BlackHoleEmailSender` reads attachments that have no `file`, so development and tests fail where
  production would. `downloadAttachment` and `attachmentFile` are exported for other transports.
- `EmailSend` is `@Job({ runAs: 'initiator' })`: a deferred mail reads its attachments as the principal
  that queued it. A mail queued without a principal, or by a delegated or impersonating principal, runs
  unattended, so a guarded attachment is refused.
- Templates are still read by the transport. Give template filesystems, and the filesystems of
  `users.email.*.attachments`, no `authz.fs` entry: those mails often run without a user.

### File systems (`@spinajs/fs`, `@spinajs/fs-s3`, `@spinajs/fs-ftp`, `@spinajs/fs-onedrive`, `@spinajs/authz-fs`)

- **Custom providers implement protected hooks.** The public methods of `fs` (`read`, `write`, `copy`, `zip`, …) are
  concrete in the base class, and its constructor throws `InvalidOperation` when a subclass overrides one (`resolvePath`,
  `tmppath`, `tmpname`, `resolve` and `dispose` stay overridable). Rename each override to its hook; hooks receive
  normalised paths. See `docs/fs/07-middlewares.md`.

  ```ts
  // 2.x
  public async read(path: string, encoding?: BufferEncoding) { /* … */ }
  // 3.0
  protected async doRead(path: string, encoding?: BufferEncoding) { /* … */ }
  ```

- **Paths are normalised on every provider** (`normalizeFsPath` from `@spinajs/fs`, against `fs.BasePath`). A path that
  climbs above the root, holds a NUL byte, is a drive or UNC path outside the base path, or has a segment holding `:`
  or ending in `.` or a space (Win32 aliases) throws `InvalidArgument` (400) before any IO, with or without
  middlewares. `fsNative` takes `BasePath` from `Options.basePath`, the working directory without one. Without a
  `basePath`, an absolute path outside the working directory maps under it on POSIX (`/etc/passwd` is
  `<cwd>/etc/passwd`) and, as a drive path, throws `InvalidArgument` on Windows.
- `upload(srcPath, …)` reads the local `srcPath` unchecked by contract: middlewares check only the destination. Never
  pass a user-controlled `srcPath`.
- `FsMiddleware` (new) runs `before` and `after` every public file method of every provider, in ascending `order`.
  Register it by class (`@Injectable(FsMiddleware)`): while a factory or an instance is registered, every file action
  throws `InvalidOperation`. Middlewares are resolved on each action, so import order against `fsService` does not
  matter. A middleware sees the targets (normalised path,
  `file` or `dir`, access, role), the other arguments as `ctx.args`, and unchecked `ctx.exists()`, `ctx.isDir()` and
  `ctx.hasEntries()` probes. Calls a provider makes inside an action skip middlewares. `fs.middlewareTimeoutMs`
  (default 30000) bounds the `after` hooks of a `writeStream`.
- `hasEntries(path)` (new) tells whether a directory holds anything; it is checked as `list`. On `fsS3` nested keys
  count.
- `upload(src, dest?, { exclusive: true })` (new) throws `ResourceDuplicated` when `dest` exists: atomic on `fsNative`
  (`COPYFILE_EXCL`) and `fsS3` (`IfNoneMatch: '*'`), an `exists()` check on `fsFTP`, forwarded by `fsTemp`. The
  options reach middlewares as `ctx.args[1]`, and every `before` runs first: authz-fs refuses an upload without
  `fs:write` with `AccessDenied` whether or not `dest` exists. `@spinajs/configuration-http` stores config files this
  way; a refused upload leaves a same-named file in place.
- `signedUrl(path, { until, disposition })` and its alias `getSignedUrl(path, until)` exist on every provider; one
  without signed URLs throws `MethodNotImplemented`.
- `fsOneDrive` (`@spinajs/fs-onedrive`) implements no operation: its hooks are stubs that throw
  `MethodNotImplemented`. On a filesystem with `authz.fs` enabled every create and `rm` is therefore refused before
  the IO, because the `isDir` probe throws.
- `zip()` without `dstFs` writes to `fs-temp` on `fsNative`, into itself on `fsTemp`, and to the provider's temp fs on
  `fsS3` and `fsFTP`. `unzip() without `dstFs` extracts into the same provider on `fsNative` and `fsTemp`, into the temp fs on `fsS3`
  and `fsFTP`.
- **authz-fs checks through `AuthzFsMiddleware`** (order 100): `fs:<access>` on every path an action touches, under
  the mode of that path's own filesystem. Per-file rights are rows of `fs_acl` (`fs`, `path`, subject, relation); a
  row on a directory covers everything under it, and `rm` of a directory drops the rows under it (on `fsS3` every key
  is a file). A relation becomes a permission only through an RBAC relation grant, eg.
  `{ permission: 'fs:write', relation: 'editor', on: [{ type: 'fs', id: 'uploads' }] }`. With `stampOwner` the first
  writer of a free path gets an `owner` row. `FsAcl` changes rows and asserts the new permission `fs:manage` on the
  file and directory refs of the path. See `docs/authz-fs/README.md`.
- `authz.fs.<name>` keys are `mode`, `domain`, `stampOwner`, `list` and `signedUrl`. `metadata`, `resolver`,
  `inherit`, `policies` and `operations` fail boot. authz-fs builds no models and creates no domains.

### Electron (`@spinajs/electron`)

- `__spinajsIpcBridge:call` and `__spinajsIpcBridge:callOnOrmConnection` run in the main process under
  `authz().runAs(SYSTEM, 'electron-ipc')`. With `authz.audit.runAs` on, each call writes one audit
  entry. Calls to the `Log` service run as they are, so renderer log lines write no audit entries.
- `__spinajsIpcBridge:callSync` answers synchronously and cannot run as `SYSTEM`: it runs unattended,
  so a scoped ORM query or an authz check inside it is denied.
- An app that never boots authz runs IPC calls as before.
- A sync call to a service that is not registered returns the error instead of throwing a `TypeError`.

### Log (`@spinajs/log`)

- Log lines written while a principal is current (in a request, under `runAs`, in a job run) carry a
  `Principal` field: the principal as `type:id`, with control characters escaped.

### Telemetry, configuration-http, queue-http-progress

- Telemetry: a slot set to `'AccessPolicy'` checks `telemetry.auth.permissions.<endpoint>` (default
  `telemetry:read`); `telemetry.auth.token` still works through a `service:telemetry` principal; the
  development bypass needs `telemetry.auth.skipInDevelopment: true` and an env that names development.
- configuration-http: its routes need `configuration:read` or `configuration:update`
  (`admin.configuration`). In an app where authz guards the config model, `configuration-db-source`
  persists and polls as `SYSTEM`, and starts only once the HTTP server listens.
- queue-http-progress: the status route needs `job:read` on the job (the initiator's own jobs, through
  `authz-queue`); without `authz-queue` imported it answers 403.

### WebSocket server (`@spinajs/http-socket` v3)

The v2 API is gone; no package in the repository used it. The full notes are in
`packages/http-socket/RELEASE_NOTES.md`; the breaking parts:

| Removed (v2) | Use instead |
|---|---|
| `WebsocketServer` | `SocketServer`, `@Injectable`, resolved after `HttpServer` |
| `SocketServerMiddleware.before` | `SocketPrincipalSource` (handshake → `Principal`, or a refusal) |
| `SocketServerMiddleware.onConnect` / `onDisconnect` | `@OnConnect()` / `@OnDisconnect()` on a socket controller |
| `SocketController` + `ISocketEvent` | `BaseSocketController` + `@SocketController(prefix)`, `@Command`, `@OnEvent` |
| `SocketMiddleware.execute` | a `SocketCommandStage`, `@SocketPolicy` or `@SocketAccess` |
| `SocketRouteArgs` | `SocketArg` + `@SocketParameter` |
| `ConnectionLogMiddleware` | the per-command debug line and the `socket_*` metrics |

- Socket controllers live in `system.dirs.socketControllers`. There is no `@User()`: use
  `@Connection() conn` and read `conn.user`.
- A connection without credentials runs as `UNATTENDED`; set `http.socket.auth.required: true` to refuse
  it. A source that yields a system or unattended principal refuses the handshake. Cookies are never a
  socket credential. The legacy rbac policies are not supported on sockets; use `@SocketAccess`.
- `http.socket.cors.origins` (default `[]`) admits cross-origin pages; an empty list refuses every
  cross-origin handshake. `Origin: null` and JSONP polling are refused.
- `SocketPrincipalSource.revalidate()` is tri-state (`'valid' | 'invalid' | 'unavailable'`); live
  connections re-check their principal every `http.socket.auth.revalidateMs` (default 60 s).
- `auth.protocol` must be `1`, `auth.clientId` 1 to 128 printable ASCII characters; names and ids are
  checked at startup and on every frame. `SocketHub` refuses `to([])`, empty room names and `sys.*`
  names.

### ARCH-6: RBAC and ABAC data shapes live in their own packages

`AuthzCommand` and `AuthzAdminQuery` are now built from `AuthzCommandMap` and `AuthzAdminQueryMap`, which
models extend by module augmentation. `@spinajs/authz` no longer exports the RBAC and ABAC data shapes:

| Type | Import it from |
| --- | --- |
| `Assignment`, `AssignmentSubject`, `SubjectSelector`, `RuleDef`, `LinkDef` | `@spinajs/authz-rbac` |
| `Policy` | `@spinajs/authz-abac` |

- Code that builds RBAC commands (`assignment.*`, `set.*`, `link.*`, `rule.*`) or ABAC commands (`policy.*`)
  as `AuthzCommand` must import something from `@spinajs/authz-rbac` or `@spinajs/authz-abac`, which brings
  the augmentation along. Otherwise those kinds do not type-check. The same goes for the RBAC queries
  (`assignments`, `links`, `rules`, `holders`) and `policies`.
- The sugar methods of `AuthzAdmin` (`assign`, `createLink`, `putRule`, `putPolicy`, ...) are typed from
  those packages. Without them their parameters are `never`.
- `AuthzAdmin.list()` accepts any query kind a registered `AuthzAdminReader` claims.
- `@spinajs/authz-http-admin`: the batch body schema is built from `AuthzCommandSchemaSource`
  contributions. `describeAuthzAdminDocument(doc, basePath?, schemas?)` takes the schemas to document, and
  `AuthzAdminSchemaProvider.schemas()` returns them with every registered source.
- `@spinajs/authz-testing` carries structural copies (`TestAssignment`, `TestRuleDef`, `TestAbacPolicy`,
  `TestAdminCommand`, `TestAdminQuery`, ...); the kit's `AdminHttpHandle` takes `TestAdminCommand` and
  `TestAdminQuery`.

## Notes for maintainers

- Static analysis runs in the `analysis` job of `build.yml` after a build: `npm run lint` (one root
  `eslint.config.mjs`, typed rules, `complexity` max 15), `npm run deps` (dependency-cruiser),
  `npm run knip` (report only) and `npm run check:packages` (publint, attw). Lint and deps fail only on
  new findings; old ones are in `eslint-suppressions.json` and `.dependency-cruiser-known-violations.json`.
  Typed lint reads the built `lib/*.d.ts` of sibling packages, so build before linting locally.
- authz-queue pins `@spinajs/queue`: the queue release must ship `hooks.js`, `hook-runner.js` and
  `jobOptions`.
- authz-orm must load once per process; a second copy (another install, or its ESM and CJS builds
  together) throws when it loads.
- Release gate 7 (speed) is open while the owner reviews its limits (plan §12 item 7). The full
  numbers are in `packages/authz-rbac/bench/RESULTS.md`; the other gates are tracked in the plan.
- Release gate item 4 is a manual release step: run `AUTHZ_FS_S3=required npm test` in `packages/authz-fs` against
  localstack, so authz-fs's B28 runs on fsNative, fsTemp and fsS3 and an unreachable localstack fails instead of
  skipping the S3 suite.

---

# Release notes — ORM unified dirty tracking

> Branch `feat/orm-unified-dirty-tracking`. Design:
> `docs/superpowers/specs/2026-08-25-orm-unified-dirty-tracking-design.md`.

## BREAKING CHANGES

### `@spinajs/orm` — one change-tracking mechanism

`ModelBase` no longer keeps a write-time dirty list. The snapshot taken at hydration and after
every write is the only state; everything is derived from it.

| Removed | Use instead |
|---|---|
| `IsDirty` setter (`model.IsDirty = false`) | Persist the model, or `takeSnapshot()` to re-baseline by hand. |
| `markDirty(prop)` | Nothing — `attach()` / `detach()` are visible to `changeSet()` directly. |
| `changedColumns()` | `changeSet().map((c) => c.Column)` |
| The constructor's `Proxy` | Nothing — `new Model()` returns the plain instance. |

Behaviour changes:

- `IsDirty` is `true` for a model that has never been in the database (`IsNew`), and `false`
  again when a write restores the original value. It is computed on every read.
- `IsNew` and `changeSet(): IModelChange[]` (`{ Column, OldValue, NewValue }`) are new.
- Model members and column names share one namespace (active-record); a column named like a
  `ModelBase` member shadows it. The diff accessor is `changeSet()` — not `changes` — because
  `changes` is a real column name in downstream schemas.
- `insert()`, `refresh()` and `archive()` take a fresh snapshot after their statement, so a
  following `update()` on the same instance writes only what changed since. `insert()` now awaits
  its statement internally.
- `SingleRelation.attach()` on a `RelationType.Query` relation no longer flags the owner dirty;
  there is no column such a flag could write.
- `Relation.update()` persists every member that is `IsDirty` (new, or changed since loaded).
- `SingleRelation.attach(obj)` / `detach()` now also write the owner's foreign-key column (the
  target's join-column value, or `null`), and `toSql()` writes `NULL` for a detached relation.
  Before, `detach()` + `update()` — and therefore `SingleRelation.remove()` — wrote the old key
  back and never cleared the reference. A relation whose `populate()` found no row still keeps
  the row's key, as before.
- Foreign keys are resolved from the relation's **join column** (`Relation.PrimaryKey`)
  everywhere a model is serialized — `toSql()` in both `ModelToSqlConverter`s, the diff,
  `attach()`, and the unit of work's pending keys (`IPendingForeignKey` gained `JoinColumn`
  — required, a compile break for external code constructing one). Previously the target's
  primary key was used even when `@BelongsTo` declared another column. A relation holding a
  target overrides a direct write of the raw foreign-key column. Three paths remain exceptions
  and still stamp the target's **primary key**: the plain-object payload path
  (`StandardObjectToSqlConverter`); `OneToOneRelationHydrator` and `DbPropertyHydrator`, where a
  model instance passed under a relation or foreign-key name is stamped as `PrimaryKeyValue`
  (`packages/orm/src/hydrators.ts:39,120`); and `StandardModelDehydrator`'s foreign-key fallback
  (`packages/orm/src/dehydrators.ts:38`). The write path and the diff still resolve the join
  column correctly, so the rows that reach the database are right — but the in-memory and
  dehydrated value can be the primary key until the next write-back.
- `ForwardBelongsTo(ref)` without an explicit `primaryKey` now defaults the join column from the
  **target** model's primary key, resolved lazily on first access; it previously defaulted from
  the **source** model's. No in-repo caller relies on that default, so nothing here changes —
  flagged because the decorator is a published export, and an external model whose source and
  target primary keys differ will now join on a different column.
- After every successful write the foreign-key columns are reconciled with their relations
  before the fresh snapshot is taken, so a model converges to clean. Static bulk
  `Model.insert()` now re-baselines (and reconciles) model instances too.
- `SqlTimeValueConverter` (`@spinajs/orm-sql`) implements the snapshot hooks, so a `time` column
  (`TimeSpan`) baselines by value instead of `UNCOPYABLE` — previously such a column was reported
  as changed on every diff, with no usable `OldValue`, and its model never converged to clean.

---

# Release notes — email / queue / templates reliability overhaul

> Branch `feat/email-queue-templates-reliability`. These notes cover breaking changes and
> new behavior for consumers of the published `@spinajs/*` packages.

## BREAKING CHANGES

### `@spinajs/email` — connection configuration keys renamed

| Old key | New key | Notes |
|---|---|---|
| `email.connections[].pass` | `email.connections[].password` | **No fallback is provided.** A config still using `pass` will authenticate with an undefined password and fail at SMTP `verify()` on startup. |
| `email.connections[].sender` | `email.connections[].service` | `sender` was never read by the DI layer (`@AutoinjectService` always resolved the `service` key), so working configs already use `service`. The interface and JSON schema now match reality. |

### `@spinajs/email` — API renames

- `EmailService.processDefferedEmails()` → `processDeferredEmails()` (typo fix).
- Default queue routing key fixed: `EmailSendJob` → `EmailSend`. Routing is by job class
  name; the old key never matched, so deferred emails fell through to the default
  connection. If your config copied the old routing entry, rename the key.

### `@spinajs/queue` — newly registered migrations

Migrations `Queue_2026_07_02` (adds `LastError`, `MaxAttempts`, `UpdatedAt`) and
`Queue_2026_07_10` (adds `Phase`, `Message`) are now exported and therefore actually
registered/executed by the ORM. Deployments that never ran them will get the new
`queue_jobs` columns on next migration run. The `Status` column default is preserved
across the MySQL `MODIFY COLUMN` path, and rows are also inserted with an explicit
status so tracking no longer depends on a DB default.

## New behavior

### Deferred email retry, dead-letter, and failure reporting (`@spinajs/email`)

- Deferred emails (`sendDeferred`) now retry: `RetryCount` is taken from the new
  `email.retry.count` config (default **3**) or a per-email `retryCount` override.
  Previously deferred emails were marked dead on the first failure.
- New queue event **`EmailSendFailed`** is emitted exactly once when a deferred email
  permanently fails (all retries exhausted), carrying recipients, subject, JobId,
  attempt/max, and the error message. Subscribe to it to alert on failed mail.
- The default (black-hole) connection config documents a dead-letter channel
  (`defaultQueueDeadLetterChannel: 'email-jobs-dlq'`); real transports honor it.
- A failed `EmailSent` notification emit can no longer fail a successful send (which
  previously could cause a duplicate email via job retry).

### SMTP transport hardening (`@spinajs/email-smtp-transport`)

- Text-only emails (no template) now work; previously they threw `IOFail`.
- `sendMail` is guarded by an in-process resilience pipeline: 30 s timeout + 2
  exponential-backoff retries by default, configurable per connection via
  `resilience: { retries, delay, timeout }`. Note: SMTP retries are inherently
  non-idempotent — a retry after an ambiguous failure may deliver a duplicate.
- Connection verification failures are logged and rethrown as `UnexpectedServerError`
  with the original error preserved as the inner cause.

### Queue core (`@spinajs/queue`)

- `QueueService.emit()` / `QueueJob.emit()` now return the generated `JobId`
  (previously always `undefined`).
- `deduplicate` (default `true`) is implemented: a redelivered job whose `JobModel`
  row is already terminal is skipped instead of re-executed.
- `JobModel.MaxAttempts` is populated at first receipt.
- New overridable hook `QueueJob.onFailed(err, ctx)` runs after each failed execution
  (`ctx.isFinal` marks the dead-lettering failure); hook errors are logged, never mask
  the original failure.

### Metrics (Perf facade → structured logs + Prometheus)

- `template.render` / `template.compile` spans with an `engine` label
  (`@spinajs/templates`).
- `email.send` spans and `email.sent` / `email.send.failed` counters labeled by
  connection (`@spinajs/email`).

### Templates (`@spinajs/templates`, `-pug`, `-handlebars`)

- Compile caching consolidated onto one mechanism honoring
  `templates.cache.mode: 'cache' | 'revalidate' | 'always'` (dev default `always`,
  prod default `cache`).
- Renderers no longer mutate the caller's model object during rendering.
- Render timing log entries report real durations (a timer-key bug made handlebars
  always report 0 ms).

---

# Release notes — argon2 limiter safety (`@spinajs/authn-local`)

## New behavior

- The hasher queue is bounded. `authn.local.hasher.maxQueue` (default **64**) is the number of hash and
  verify operations that may wait for a slot. Beyond it they reject with `HasherBusy` at once, and the
  local strategy answers the login with a `throttled` failure and `Retry-After: 1`.
- `authn.local.hasher.maxConcurrent` has no fixed default any more: unset, it is
  `max(1, UV_THREADPOOL_SIZE - 1)`, so 3 with the Node.js thread pool of 4 (it was 8). Apps that rely on 8
  must set it, and should raise `UV_THREADPOOL_SIZE` with it.
- A strategy may answer `{ ok: false, reason: 'throttled', retryAfterSeconds }` when it is short of
  capacity; the core passes the wait on. The argon2 cost stays pinned; the schema still refuses cost keys.

# Release notes — authn-keys uses the core NonceStore

## BREAKING CHANGES

### `@spinajs/authn-keys` — `KeyNonceStore` is gone

`JwsAssertionStrategy` and `HttpSignatureStrategy` claim each `jti` and signature nonce in the core `NonceStore` (`@spinajs/authn/contracts`), the store `@spinajs/authn-oidc` already uses. Removed from `@spinajs/authn-keys`: `KeyNonceStore`, `DbKeyNonceStore`, `MemoryKeyNonceStore` and the `AuthnNonce` model. `nonceKey` stays. The `authn_nonce` table and its model now belong to `@spinajs/authn-orm` alone.

Only `@spinajs/authn-orm` registers a `NonceStore` (`DbNonceStore`). Without one, the two strategies refuse to boot with an error that names `@spinajs/authn-orm`; there is no memory fallback.

| Before | After |
| --- | --- |
| `DbKeyNonceStore` registered by importing `@spinajs/authn-keys` | `import '@spinajs/authn-orm'` (`DbNonceStore`) |
| `DI.register(MemoryKeyNonceStore).as(KeyNonceStore)` | `DI.register(MemoryNonceStore).as(NonceStore)`, with `MemoryNonceStore` from `@spinajs/authn/nonces` |
| `@Injectable(KeyNonceStore) class X extends KeyNonceStore` | `@Injectable(NonceStore) class X extends NonceStore` |
| `@Autoinject(KeyNonceStore)` in a custom key strategy | `@Autoinject(NonceStore)` |
| `new HttpSignatureStrategy({ registry, nonces: new MemoryKeyNonceStore() })` | the same with `new MemoryNonceStore()` |

The claim semantics are the same, so existing `authn_nonce` rows stay valid. `DbNonceStore` also rejects keys over 160 characters, which `nonceKey` never produces. A replaced `NonceStore` now serves the OIDC `state` claims too.
# Release notes — session restore: one read, no write per request

- `@spinajs/authn-http`: an authenticated cookie request now restores its session once.
  `AuthnImpersonationService.principalOf(session, ctx)` accepts the restored `Session` and runs every
  lifetime, status, max-minutes and guard check on it. A bare `SessionHandle` still works and is restored
  as before.
- `@spinajs/authn-session`: `DefaultSessionIssuer.restore` writes the row only when the last-seen time or
  the expiry moves by `authn.session.touchThresholdSeconds` (new key, default `60`). Otherwise it does not
  write at all. As a result, the stored idle deadline can trail the last request by up to the threshold.
  Set the key to `0` to get the old write on every restore.
