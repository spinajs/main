---
area: http
paths:
  - 'packages/*/src/controllers/**'
  - 'packages/http/src/base-controller.ts'
  - 'packages/http/src/controllers.ts'
  - 'packages/http/src/controller-*.ts'
  - 'packages/http/src/*-controller-metadata.ts'
  - 'packages/http/src/manifest-runtime-types.ts'
  - 'packages/http/src/cache*.ts'
  - 'packages/http/src/cli/**'
  - 'packages/http/src/route-builder.ts'
  - 'packages/http/src/route-index.ts'
  - 'packages/http/src/configured-types.ts'
  - 'packages/http/src/decorators.ts'
  - 'packages/http/src/interfaces.ts'
imports:
  - '@spinajs/http'
  - '@spinajs/http/cache'
symbols:
  - BaseController
  - BasePath
  - Controllers
  - ControllerSource
  - MountWhen
  - ControllerMetadataProvider
  - DefaultControllerCache
  - buildRouteHandlers
  - createActionHandler
  - createPolicyGate
  - extractRouteArgs
  - resolveConfiguredTypes
  - Route
  - RouteIndex
  - RoutePathMatcher
---

# HTTP reviewer: controllers, discovery and the route chain

This file covers controllers and their routes, how an action gets its work done, how controllers are found and mounted, how an
application replaces a shipped one, the controller cache, and the parts a route chain is built from. Values of an action belong
to `arguments.md`, answers to `responses.md`, thrown errors to `errors.md`, policies to `guards.md`, middlewares to
`middlewares.md`.

## Read first

- `../_common.md`
- `packages/http/CLAUDE.md`, as it was before the pull request
- `.claude/skills/using-http/SKILL.md`, "Rules"
- by feature: `docs/http/02-controllers-and-routing.md`, `docs/http/03-controller-discovery.md`,
  `docs/http/21-controller-cache-and-cli.md`, `docs/http/32-route-chain-building-blocks.md`,
  `docs/users-http/10-controller-overrides.md` when a shipped controller is replaced

Before you look for breaks, list each route the pull request adds or changes: method, **full** path (prefix, base path, route
path), class, service it calls, and the directory or call that mounts it. Most rules below need that list.

## Actions and services

### HTTP-CONTROLLER-01 (block): the action calls a service, and the service does the work

**Why:** work inside an action cannot be used by a command, a job or a socket, and the next place that needs it gets a copy.
**Choices:**

| Work | Where |
| --- | --- |
| load the one row that the path or the query names | `@FromModel()` of `@spinajs/orm-http`, as an argument |
| build an unsaved model from the body | `@AsModel()`, as an argument |
| query, list, count, several writes, transaction, mail, event, job | a method of an injected service |
| choose the response class from the result | the action |

**Find:** read each new or changed action, and each private method, helper function and base class it calls. Mark every line
that is neither a call to a service nor the choice of a response.
**Break:** one of these is reached from the controller without a service between:
- a query built on a model or a connection, also in a helper function that the controller file holds or imports;
- a transaction, or two writes that belong together;
- a business decision: a price, a state change, an "is this allowed now";
- a call to another system: `fetch`, an SDK, a mail server.
**Not a break:** the table's first two rows, and then one `insert()`, `update()` or `destroy()` of that one model with nothing
else to do. A change of the result's shape for the answer. Two service calls in a row that do not have to succeed together.
**Lint covers:** `no-query-in-controller` reports `Model.select()` and the like written directly in a controller class. A query
in a helper, a transaction and a business decision are yours.
**Source:** `.claude/skills/using-http/SKILL.md`, "Rules".

    // bad: the query only moved one line up, out of the class
    const overdue = () => Invoice.select().where('DueAt', '<', DateTime.now());
    ...
    return new Ok(await overdue());

    // good
    @Autoinject(InvoiceService)
    protected Invoices: InvoiceService;
    ...
    return new Ok(await this.Invoices.overdue());

### HTTP-CONTROLLER-02 (block): a controller gets its services and its configuration from the container

**Why:** a service that is made by hand cannot be replaced by the application, is not closed at shutdown, and is a second
instance beside the real one.
**Choices:**

| Way | Fits | Does not fit |
| --- | --- | --- |
| `@Autoinject(Service) protected X: Service` in the class | every shared service | a service that needs one instance per request |
| `@FromDI()` on the parameter | a `@NewInstance()` service that one request uses up | a shared service, which needs no lookup on each request |
| `@Config('key')` in the class | a configuration value | the choice of an implementation: `@AutoinjectService('key')` |

**Find:** look at the fields and at every `new` in the controller. For a service that keeps state, open its class and read its
decorators.
**Break:** `new SomeService(...)` in a controller; a service taken from `req` or from a module variable; a service that keeps
the state of one request, injected with `@Autoinject` into the shared controller.
**Not a break:** `new` of a response, an error or a plain value object.
**Lint covers:** `no-di-in-class` reports `DI.get()` and `DI.resolve()`. `new` and the choice are yours.
**Source:** `.claude/skills/using-di/SKILL.md`, "Rules"; `docs/http/04-route-arguments.md`, "Decorators".

### HTTP-CONTROLLER-03 (block): a controller holds no data of a request

**Why:** there is one instance of a controller for all requests. Two requests at the same time read each other's value, so one
user can see the data of another.
**Find:** search the class for each `this.<field> =` outside `resolve()`, and for collections in fields that an action adds to.
Ask which request the value comes from.
**Break:** an action, or a method it calls, stores an argument, the user, a model or a result in a field and reads it later.
**Not a break:** a value that is equal for all requests, set in `resolve()`. Data for one request in `req.storage`
(`HTTP-STORAGE-01` in `server.md`).
**Source:** `docs/http/02-controllers-and-routing.md`, "Services and extension points": each controller is a singleton.

    // bad
    public async show(@FromModel() order: Order) {
      this.order = order;
      return new Ok(await this.render());
    }

### HTTP-CONTROLLER-04 (block): every parameter of an action has a route argument decorator

**Why:** the server passes `req`, `res` and `next` after the decorated arguments. A last parameter without a decorator gets one of
them: the action then reads unchecked input, or writes an answer that skips the middlewares. One that stands before a decorated
parameter is always `undefined`.
**Find:** in each action compare the number of parameters with the number of decorated ones.
**Break:** an undecorated parameter. This is so when it is called `req` on purpose, and also when a decorator was forgotten.
**Lint covers:** `no-raw-request` reports `@Req()` and `@Res()`. A parameter without a decorator is not reported.
**Source:** `docs/http/02-controllers-and-routing.md`, "How it works"; `.claude/skills/using-http/SKILL.md`, "Rules".

    // bad: `_req` is the express request, and no tool says so
    @Post('import')
    public async import(@Body() dto: ImportDto, _req: Request) { ... }

### HTTP-CONTROLLER-05 (block): every way out of an action returns a `Response` or throws

**Why:** an action that returns a plain object answers 500. One that returns nothing answers 404, also after the work was done.
**Find:** follow each branch of the action to its end: early `return`, the end of a `switch`, a `catch`.
**Break:** a branch returns an object, an array, a string, `null` or nothing.
**Not a break:** the branch ends in a service call that always throws. Which response class is right belongs to `responses.md`.
**Source:** `docs/http/02-controllers-and-routing.md`, "Important behaviour".

## Routes

### HTTP-CONTROLLER-06 (block): the written path is the path that clients call

**Why:** a wrong path mounts without an error, and clients get 404.
**Choices:** `@Get('list')` is `list` under the base path. `@Get('/')` is the base path itself. `@Get()` takes the **method
name** as the path. A class without `@BasePath` takes its class name in lower case, such as `userscontroller`.
**Find:** write the full path from `http.controllers.route.prefix`, `@BasePath` and the route decorator, and compare it with the
docs, tests and clients in the pull request.
**Break:**
- a leading slash before a segment: `@Get('/list')` under `users` gives `/users//list`;
- `@Get()` or `@Post()` on a method with a general name, such as `list` or `create`, when nothing in the pull request names the path
  that results: `POST /orders/create`. Write `'/'` or the segment;
- a renamed method behind an empty decorator, which renames a public path;
- a new controller without `@BasePath`;
- an application writes the version of its whole API, such as `v2/`, in every `@BasePath`. It belongs in
  `http.controllers.route.prefix`.
**Not a break:** `@Get('/')`.
**Lint covers:** nothing here. `spinajs doctor` reports the double slash as `HTTP003`, but no check of this repository runs it.
**Source:** `docs/http/02-controllers-and-routing.md`, "Path rules" and "Best practices".

### HTTP-CONTROLLER-07 (block): no route is hidden by another one

**Why:** the first route that matches answers. The hidden one is never called, and the other runs with a wrong value:
`GET users/export` loads the user with the id `export`.
**Find:** for each new route look at the routes of the same method in the class **and** in every other controller with the same
base path. Compare the order of the methods in the class.
**Break:**
- a fixed segment is declared after a parameter at the same place: `@Get(':id')` above `@Get('export')`;
- the same method and path in two controllers without a replacement (`HTTP-CONTROLLER-10`);
- a new controller uses the base path of a shipped one and adds a fixed segment where that one has a parameter;
- a subclass adds a fixed segment where its parent has a parameter. The inherited routes come first, so the new one is hidden. Put
  it in an own controller with an own base path;
- `@Head(path)` below a `@Get` that matches the same path: `GET` answers `HEAD` too.
**Not a break:** the two differ by method or by the number of segments: `:id` does not match `me/settings`.
**Lint covers:** nothing here. `spinajs doctor` reports both forms as `HTTP001` and `HTTP004`, but no check of this repository
runs it.
**Source:** `docs/http/02-controllers-and-routing.md`, "Overriding a package controller";
`docs/users-http/10-controller-overrides.md`, "Best practices"; `docs/compiler/diagnostics/HTTP004.md`.

    // bad: GET reports/latest runs byId('latest')
    @Get(':id')
    public async byId(@Param() id: number) { ... }

    @Get('latest')
    public async latest() { ... }

### HTTP-CONTROLLER-08 (block): a controller class has a name that no other controller has

**Why:** the loader keeps one controller for each class name. The second one is dropped without a message, and all its routes
answer 404.
**Find:** run `graphify explain "<Name>"`, or search the source of all packages for the class name. Short names such as
`UsersController` or `AdminController` are the usual case.
**Break:** another controller with the same class name in this package or in one that an application loads beside it.
**Lint covers:** `npm run check:di-names` sees only classes that register in the container when a package is imported. A scanned
controller does not.
**Source:** `docs/http/02-controllers-and-routing.md`, "Important behaviour".

### HTTP-CONTROLLER-09 (fix): a package lets the application move its admin paths

**Why:** the application cannot edit a shipped decorator. A fixed path such as `admin/users` can clash with a route it already
has.
**Find:** look at `@BasePath` of a controller that a package ships for administration, and at the configuration of the package.
**Break:** the base path is a plain string and there is no configuration key for it. Or: code builds a link from
`Descriptor.BasePath`, which is not the configured path.
**Not a break:** a path that a standard fixes. A controller that the application has to subclass anyway.
**Source:** `docs/http/02-controllers-and-routing.md`, "Moving a controller to another path".

    // good: the key has a default in the package and an entry in its schema
    @BasePath({ config: 'reports.http.admin.basePath', default: 'reports/admin' })
    // and for links: this.BasePath

## Replacing a shipped controller

### HTTP-CONTROLLER-10 (block): the change uses the smallest extension point, registered before boot, and never a copy

**Why:** a copied controller does not get the security fixes of the package. Two mounted controllers on one path answer by
chance, by mount order.
**Choices:**

| Change | Use |
| --- | --- |
| another path | the configuration key of `@BasePath` |
| what the work does | replace the service: `DI.register(Mine).as(TheService)` |
| one step of an action | subclass, and override the protected method that the controller offers |
| a whole action, its checks or its answer | subclass, redeclare the route, and `DI.register(Mine).as(TheirController)` |
| new routes beside the shipped ones | an own controller with an own base path |

**Find:** compare the changed class with the shipped controller. Look for what the subclass repeats, for the `DI.register` call,
and for who imports the module of that call before the server starts.
**Break:**
- a copy of the shipped class, or of an action, where a row above it in the table does the job;
- a subclass without `DI.register(Mine).as(Theirs)`: both mount, and the log only warns;
- the call is inside `bootstrap()`, a function, a loop, an `if` or a `try`: the manifest then keeps both controllers, and
  `generate:openapi` stops with a duplicate operation;
- nothing imports the module of the call, or it runs after `Controllers` is resolved.
**Not a break:** a test that registers its class before it resolves `Controllers`.
**Source:** `docs/http/02-controllers-and-routing.md`, "Overriding a package controller" and "Best practices";
`docs/users-http/10-controller-overrides.md`, "Best practices" and "Patterns and antipatterns"; `docs/manifest/diff-and-ci.md`,
"Inherited routes and compiler upgrades".

### HTTP-CONTROLLER-11 (block): a subclass does not open a route by adding a policy beside the inherited one

**Why:** decorators at one place are alternatives. A `@Policy` on a subclass is added to the group of the parent at the same
place, so a caller who passes **either** gets in. The author meant "both".
**Choices:** to narrow with `@Access`, write the whole new `@Access(...)`: it replaces the inherited one. To narrow with
`@Policy`, put it at the other place, class or route: the class and the route must both pass.
**Find:** for a controller that extends another concrete controller list the guards of the parent, on the class and on each
route. Put the guards of the subclass beside them.
**Break:** the subclass has a `@Policy` at a place where the parent has one; or a new `@Access` that is weaker than the one it
replaces, without a word in the PR text.
**Lint covers:** `no-policy-beside-access` sees the two in one class only, not in a parent.
**Source:** `docs/http/13-policies.md`; `docs/authz-http/01-protecting-routes.md`; `packages/http/src/decorators.ts`,
`Policy()`.

    class ReportsController extends BaseController {
      @Get('export') @Policy(SignedIn)
      public async export() { ... }
    }
    class MyReports extends ReportsController {
      // bad: signed in OR admin
      @Get('export') @Policy(IsAdmin)
      public async export() { ... }
    }

### HTTP-CONTROLLER-12 (block): an own `resolve()` calls `super.resolve()`

**Why:** `BaseController.resolve()` builds the router. Without it the boot fails; with it in the wrong place, a route starts
without the thing it needs.
**Find:** look at each `resolve()` in a controller or in a shared base class.
**Break:** no `await super.resolve()`; a call without `await`; an early `return` above it; state that an action reads and that
is created after it in a way that can fail.
**Not a break:** work before the call that must stop the registration when it fails, such as resolving a configured policy.
**Source:** `docs/http/02-controllers-and-routing.md`, "Best practices".

## Discovery and mounting

### HTTP-DISCOVERY-01 (block): each new controller is found, in the way that fits it

**Why:** a controller that nothing lists is not mounted: clients get 404 and the boot says nothing. A scan mounts all it finds,
so it ignores a condition that only another way asks.
**Choices:**

| Way | Fits | Does not fit |
| --- | --- | --- |
| `system.dirs.controllers: packageLibDirs('<package>', 'controllers')` in the package's configuration | a package in the `@spinajs` scope; the normal way | a package of another scope |
| `DI.register(X).as(BaseController)` at the top level of the entry module | one class that no directory holds; a package of another scope | a class in a scanned directory |
| `@MountWhen((container, config) => boolean)`, beside one of the other ways | a controller that a setting turns on | a switch while the server runs |
| a class that extends `ControllerSource` | the list itself is kept elsewhere | one condition: use `@MountWhen` |
| `Controllers.add(type)` | a controller that is known only after the start | anything known at boot |

**Find:** for each new controller file find the directory entry or the call that mounts it. Check that the compiled file lands
in that directory under `lib/`.
**Break:** no way lists it; the condition is in an own `ControllerSource` or around a `DI.register` call while the file is in a
scanned directory; an own loop that imports files and mounts routers; a directory written by hand where `packageLibDirs()` fits.
**Not a break:** `packageLibDir()` in a package whose configuration finds the workspace root itself. `@MountWhen` on a controller
in a scanned directory: it holds for each way. A subclass in a scanned directory that is also registered in place of a shipped
controller.
**Source:** `docs/http/03-controller-discovery.md`, "Controllers of a package", "`ControllerSource`: custom implementation" and
"Best practices".

### HTTP-DISCOVERY-02 (block): a controller file imports all that its routes need

**Why:** the scan imports the controller file, not the entry of the package. What only the entry registers is missing in an
application that just scans the directory: an error answers 500, or a guard is not found.
**Find:** list what the routes need by registration: error mapping, response schemas, named policies, argument classes. Find the
import that runs it, from the controller file on.
**Break:** the registration is only in `index.ts` of the package, and the controller file does not import it directly or through
another module.
**Source:** `docs/http/03-controller-discovery.md`, "Important behaviour"; comments at the imports of
`packages/telemetry/src/controllers/Telemetry.ts`.

### HTTP-DISCOVERY-03 (block): a shared base controller with routes is not in a scanned directory

**Why:** the scan mounts every controller class that a file in the directory exports. The routes of a base class are then open
without the checks that its subclass adds.
**Find:** look at all exports of a new file in a controllers directory, also re-exports.
**Break:** the file exports a class that has route decorators and only serves as a parent, such as `UploadController`.
**Not a break:** a base without route decorators: the scan logs a warning and mounts nothing. The base is in another directory, and
the subclass in the scanned one has its own `@BasePath`.
**Source:** `docs/upload/04-extending-the-controller.md`, "Safe mounting checklist"; `docs/http/02-controllers-and-routing.md`,
"Important behaviour"; `packages/http/src/controller-sources.ts`, `FilesystemControllerSource`.

### HTTP-DISCOVERY-04 (block): a mount condition is a real boolean, and is asked once

**Why:** another type than boolean stops the boot. The condition runs once for each boot, so a value that changes later neither
opens nor closes the routes.
**Find:** look at what the function of `@MountWhen` returns for a missing key, and at what it reads.
**Break:** `config.get('x.enabled')` without a default or a comparison; a condition on the user, the tenant or a feature that is
switched while the server runs. Such a check is a policy: `guards.md`.
**Not a break:** an `async` condition. A subclass without an own `@MountWhen`: it keeps the one of its parent.
**Source:** `docs/http/03-controller-discovery.md`, "Mounting on a condition: `@MountWhen`".

    // bad: undefined when the key is missing, and the boot fails
    @MountWhen((_container, config) => config.get('reports.http.enabled'))
    // good
    @MountWhen((_container, config) => config.get('reports.http.enabled', false) === true)

### HTTP-DISCOVERY-05 (fix): a change to the controller cache changes what is stored, and says how to rebuild

**Why:** the key of a cache entry comes from the source of the controller. A new reader of tags does not change the key, so old
entries stay and the new data never shows.
**Choices:** read one more JSDoc tag: a subclass of `DefaultControllerCache` with an entry in `tagExtractors`. Take names and
docs from another place: a class that extends `ControllerMetadataProvider` with its own `Priority`. Do not write a second
parser.
**Find:** look at a subclass of `DefaultControllerCache` or `ControllerMetadataProvider`, its registration and the notes for the
user.
**Break:** no word on `spinajs http:controllers:cache --rebuild` after a new extractor; an extractor that is pushed to replace a
built-in one, which needs `unshift`; `supports()` that is true for a controller the provider knows nothing of; a build that runs
the command before the compiler, or that shortens names.
**Source:** `docs/http/21-controller-cache-and-cli.md`, "`DefaultControllerCache`: custom implementation" and
"Important behaviour".

## Building blocks of the route chain

### HTTP-CHAIN-01 (block): a chain that is built by hand has every part that `BaseController` builds

**Why:** a missing part fails open: the route answers, without its policies or without the checks that the manifest gives.
**Choices:** extend `BaseController`, which builds the chain. Only when a route cannot be a controller, call
`buildRouteHandlers()` and mount the **whole** array it returns. `createActionHandler()` alone is for a test.
**Find:** search for the functions of `route-builder.ts` outside `packages/http/src/base-controller.ts`. Put the built chain
beside the one in `BaseController.resolve()`.
**Break:**
- handlers are picked from the array, or `createActionHandler()` is mounted without `createPolicyGate()` before it;
- `extractRouteArgs()` or `createActionHandler()` runs without the `derived` value from `derivedValidatorsOf()`;
- an own `router.get(...)` on express for something a controller can do.
**Source:** `docs/http/32-route-chain-building-blocks.md`, "The handlers of a route".

### HTTP-CHAIN-02 (fix): data that a decorator adds to a route is a typed field of `IRoute`

**Why:** a map in a module or a symbol is not copied for a subclass, is shared by every test and boot in the process, and no
reader of the route sees it.
**Find:** look at each new decorator for a route or a controller, and at where its value goes.
**Break:** a `Map` or `WeakMap` beside the class; `Reflect.defineMetadata` or a symbol property with a helper function to read
it; a `Route()` callback that reads `route` without a check, although the decorator is also allowed on a class, where it is
`null`.
**Source:** `docs/http/32-route-chain-building-blocks.md`, "Routes and decorators"; root `CLAUDE.md`, "Architecture".

    // good
    declare module '@spinajs/http' {
      interface IRoute { Audit?: string }
    }
    export const Audited = (name: string) =>
      Route((_controller, route) => { if (route) route.Audit = name; });

### HTTP-CHAIN-03 (block): a path is compared by `RouteIndex` or `RoutePathMatcher`

**Why:** the router ignores case and a slash at the end, decodes the path, and lets `GET` answer `HEAD`. An own comparison does
not, so a rule by path is passed by calling `/Admin/`.
**Choices:** "Which route serves this request?": `RouteIndex.match()`. "Which routes could serve it?": `matchAll()`.
"Which entry of my own table belongs to this path?": `RoutePathMatcher`, filled at start with `add(path, value, method)`.
**Find:** search the changed code for `req.path`, `req.url`, `startsWith`, `RegExp` and lower case calls near a path.
**Break:** own code decides by path what is allowed, limited or skipped; an empty result of `matchAll()` is read as "allowed";
`RoutePathMatcher.add()` runs for each request.
**Not a break:** the path is only written to a log or a metric.
**Source:** `docs/http/32-route-chain-building-blocks.md`, "Finding a route by path".

    // bad: /ADMIN/users passes
    if (!req.path.startsWith('/admin')) return true;

### HTTP-CHAIN-04 (fix): a configuration key that names services is read by `resolveConfiguredTypes()`

**Why:** an own lookup turns a wrong name into an empty list, and the guard or middleware is silently missing.
**Find:** look for a key that holds class names or `{ service, options }`, and for the code that turns them into classes.
**Break:** an own search by name over registered types; a name that is not found is skipped or only logged.
**Not a break:** a key that selects **one** implementation through `@AutoinjectService('key')`.
**Source:** `docs/http/32-route-chain-building-blocks.md`, "Services named in configuration".

## Changes inside the package

These rules are for a pull request that changes `packages/http/src` itself.

### HTTP-CONTROLLER-20 (block): a shared descriptor is never changed by a boot or a subclass

**Why:** a controller descriptor lives as long as the process. Data of one boot in it reaches the next test or the next
container, and a change in a subclass changes its parent.
**Find:** look at each write to `Descriptor`, `Descriptor.Routes` or an `IRoute`. Look at each new field of `IRoute` that holds
an array, a map or an object. In every package look at code that reads `Descriptor.Routes`.
**Break:** data of a boot, such as derived schemas or resolved instances, goes to `Descriptor.Routes` and not to
`controller.Routes`; a new mutable field of `IRoute` is not copied in `detachInheritedRoutes()`; code reads parameter names or
types from `Descriptor.Routes`, although with a manifest only `controller.Routes` has them.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/02-controllers-and-routing.md`, "Services and extension points".

### HTTP-CHAIN-20 (block): the order of the route chain stays

**Why:** the order is a promise. Policies decide before any work, and middlewares that other packages ship count on their place.
**Find:** look at changes in `buildRouteHandlers()`, `createPolicyGate()` and `BaseController.resolve()`. Compare them with the
order in the package guide: `beforePolicy`, policies, `outer`, `inner`, arguments, action.
**Break:**
- a handler moves before the policy gate without a `beforePolicy` reason, or arguments are read before the gate;
- the gate is skipped after a `beforePolicy` answer in a case other than a replay of `@Idempotent` or a passed deadline;
- the change edits `packages/http/test/pipeline-order.test.ts` to make it pass, without a decision in the PR text.
**Source:** `packages/http/CLAUDE.md`, "Invariants"; `docs/http/32-route-chain-building-blocks.md`, "The handlers of a route".

### HTTP-DISCOVERY-20 (block): a scan and a manifest give the same routes in the same order

**Why:** the order decides which of two routes answers. An application would change its behaviour when it starts to build a
manifest.
**Find:** look at changes in `controller-sources.ts`, in path rules and in what the loader takes from the manifest.
**Break:** a list from the manifest without `inScanOrder()`; a path rule that is written in `packages/http` and not in
`packages/manifest/src/route-path.ts`, which the server, the compiler and the OpenAPI generator share; a new decorator or
discovery way that only one of the two modes knows.
**Source:** `packages/http/CLAUDE.md`, "Invariants".

## Features without a rule

- `@Get`, `@Post`, `@Put`, `@Patch`, `@Del`, `@Head`, `@Accepts`: a wrong verb or type is seen in the first call; paths are in
  `HTTP-CONTROLLER-06`.
- `@Public(reason)`: belongs to `guards.md`.
- `@Middleware`, its order and its options: belong to `middlewares.md`.
- a `@Policy('key')` that names nothing, an unknown route type, a route on a missing method: the boot fails with a clear error.
- custom `Controllers` class: rare, and the methods to override are in `docs/http/02-controllers-and-routing.md`.
- `DI.get()` or a module-level registry in a controller: lint rules `no-di-in-class` and `no-module-state`.
- what an own `ControllerSource` returns: rare, and the docs page shows it. When to write one is in `HTTP-DISCOVERY-01`.
- `Controllers.add()` twice for one type: does nothing the second time.
- heavy parsers and new public exports of `packages/http`: in `server.md`, `HTTP-SERVER-21`.
- JSDoc of actions for the API document: belongs to `api-docs.md`.
