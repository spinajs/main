# `@spinajs/http`

The HTTP server and controller framework of SpinaJS, built on Express 5. You write controller classes with decorators; the package finds them, builds their routes, validates arguments, runs policies and middlewares, and turns what you return, or an exception you throw, into a response.

## Install

```sh
npm install @spinajs/http
```

The decorators read TypeScript metadata. Set `experimentalDecorators`, `emitDecoratorMetadata` and `useDefineForClassFields: false` in `tsconfig.json`, as for [`@spinajs/di`](../di/README.md#install).

## Features

Most parts are DI services or abstract classes. The "Services and extension points" section of a page shows how to replace or extend them.

### Controllers and arguments

| Feature | What it does |
| --- | --- |
| [Controllers and routing](02-controllers-and-routing.md) | Write a class per resource and a method per route; override a controller a package ships |
| [Controller discovery](03-controller-discovery.md) | Find controllers by folder, manifest or DI; mount one on a condition or after startup |
| [Route arguments](04-route-arguments.md) | Read query, path, body, header and cookie values, converted and validated |
| [Custom route arguments](05-custom-route-arguments.md) | Write a decorator that gives the action a value of your own, such as the current tenant |
| [Argument hydrators](06-argument-hydrators.md) | Write a hydrator that builds an object from the raw value, such as a date range |
| [Argument input filters](07-argument-input-filters.md) | Write a filter that changes or refuses argument values before they are validated |

### Requests and responses

| Feature | What it does |
| --- | --- |
| [File uploads](08-file-uploads.md) | Take files and form fields as action arguments; read an uploaded CSV or JSON file as data |
| [Upload middlewares and uploaders](09-upload-middlewares-and-uploaders.md) | Check, zip or unzip an uploaded file before it is stored; add your own step or storage |
| [Responses](10-responses.md) | Return data, a file, a page of results or a redirect; the `Accept` header picks the format |
| [Error handling](11-error-handling.md) | Give an exception a status, a stable code and a body; handle errors per route or app-wide |
| [Data transformers](12-data-transformers.md) | Write a transformer that reshapes a JSON answer when the client asks with a header |
| [Raw request bodies and digests](24-raw-body-and-digests.md) | Read the body as a stream with a byte limit, and check it against its `Content-Digest` |
| [Idempotency-Key](26-idempotency.md) | Make a route safe to retry: a repeat gets the stored reply (needs `@spinajs/idempotency`) |
| [Server-sent events](30-server-sent-events.md) | Push events to the browser over one open connection, with heartbeats and a clean stop |
| [Response contracts](31-response-contracts.md) | Check JSON replies against schemas in tests (needs `@spinajs/testing` or your validator) |

### Guards and policies

| Feature | What it does |
| --- | --- |
| [Policies](13-policies.md) | Write a policy that lets a request in or refuses it; combine policies with AND and OR |
| [CORS](16-cors.md) | Let browser apps on other origins call yours: list the origins, or set them per route |
| [CSRF guard](23-csrf-guard.md) | On by default: refuses unsafe cross-site requests. Allow an origin or exempt a route |
| [Same-origin guard](22-same-origin-guard.md) | Check in your own code that a request comes from the app's origin; build a guard on it |
| [Throttling](18-throttling.md) | Limit requests by path in configuration, or per route by address, principal or tenant |
| [Bot checks](23-bot-check.md) | Ask a captcha or score service before a route runs (needs an adapter and configuration) |
| [Client IP and trusted proxies](17-client-ip-and-trust-proxy.md) | Get the client's real address behind the proxies you list as trusted |
| [Untrusted request headers](25-untrusted-headers.md) | See which request headers the framework reads and how it checks each one |

### Server and middlewares

| Feature | What it does |
| --- | --- |
| [HTTP server](01-http-server.md) | Start and stop the server; set the port, HTTPS, static files and body parsers |
| [Route middlewares](14-route-middlewares.md) | Run code around one route, a controller or the whole app: before, on the reply and after |
| [Built-in route middlewares](33-built-in-route-middlewares.md) | Set cache headers, check content types, time a route or announce that it is deprecated |
| [Around middlewares](34-around-middlewares.md) | Write a middleware that wraps the whole route: answer in its place or see how it ended |
| [Server middlewares](15-server-middlewares.md) | Run code on requests before routing, in the order you set; replace one that ships |
| [Request storage and tracing](19-request-storage-and-tracing.md) | Read the request id, client address and trace ids in your services; access log and timings |
| [Cookies](20-cookies.md) | Read plain and signed cookies and set them on a response; set your own signing secret |
| [Request deadlines](29-request-deadlines.md) | Set a deadline, app-wide or per route: a 504 for the client and an abort signal for I/O |
| [Maintenance mode](27-maintenance-mode.md) | Answer 503 during maintenance, except on paths you allow, and while the server stops |
| [Concurrency limit](28-concurrency-limit.md) | Set a cap on requests in flight; the ones above it get 503 before routing |

### Tooling and helpers

| Feature | What it does |
| --- | --- |
| [Controller cache and CLI](21-controller-cache-and-cli.md) | Read parameter names and JSDoc ahead of time for a faster first start without a manifest |
| [Header and cookie helpers](22-header-and-cookie-helpers.md) | Read a header or bearer token strictly; build cookies and headers by hand |
| [Route chain building blocks](32-route-chain-building-blocks.md) | Build the handlers of a route yourself, for your own controller base class or a test |
| [Redacting values for logs](35-redacting-values-for-logs.md) | Hide the query values of a URL and the fields you name in a body before you log them |
| [Recipes](recipes/README.md) | Step-by-step guides, from a JSON API and uploads to rate limits, retries and shutdown |

## Quick start

A controller with three routes, then the application entry that boots the container and starts the server.

```ts sample
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { BaseController, BasePath, Body, Controllers, Created, Get, HttpServer, NotFound, Ok, Param, Post, Query } from '@spinajs/http';

class CreateUserDto {
  public name: string;

  constructor(data: Partial<CreateUserDto>) {
    Object.assign(this, data);
  }
}

@BasePath('users')
export class UsersController extends BaseController {
  /** GET /users?page=1 */
  @Get('/')
  public list(@Query() page?: number) {
    return new Ok({ page: page ?? 1, items: [{ id: 1, name: 'John' }] });
  }

  /** GET /users/42 */
  @Get(':id')
  public get(@Param() id: number) {
    if (id !== 42) {
      return new NotFound({ message: 'no such user' });
    }
    return new Ok({ id, name: 'John' });
  }

  /** POST /users  { "name": "Alice" } */
  @Post('/')
  public create(@Body() user: CreateUserDto) {
    return new Created(user);
  }
}

// Application entry.
async function main() {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();
}

void main();
```

Controllers in the directories listed in `system.dirs.controllers` are found and mounted on their own; `UsersController` above is a controller declared next to the entry for brevity.

## Not in this package

It does not authenticate users or check permissions by itself. Sign-in and sessions are in [`@spinajs/authn-http`](../authn-http/README.md) and permission checks in [`@spinajs/authz-http`](../authz-http/README.md); both plug in as policies and middlewares. It does not generate OpenAPI documents: [`@spinajs/http-swagger`](../http-swagger/README.md) does.

## Without decorator metadata

An app that boots from a manifest can drop `emitDecoratorMetadata`: argument types then come from the manifest. With no manifest to answer, the app logs a named error for each untyped argument at boot. See [Building without decorator metadata](../manifest/README.md#building-without-decorator-metadata).

## Compile cache

Node can keep the compiled code of the modules it loads on disk and reuse it on the next start. It caches only what it compiles after the cache is turned on, so start the app through a launcher that turns it on and then imports the entry. In the entry, await the boot (`await main();`) instead of `void main();`:

```ts title="src/start.ts"
// run with `node lib/start.js`
import { enableCompileCache, flushCompileCache } from '@spinajs/util/compile-cache';

enableCompileCache();
await import('./main.js');
flushCompileCache();
```

- `flushCompileCache()` writes the cache once the app listens: Node writes it at exit, which a server stopped by a signal never reaches. The first start with an empty cache writes every entry there, so its first requests wait for that write; later starts only read.
- The cache lives in a per-user folder. It stays off, without a message, when that folder cannot be created or, on Linux and macOS, when others can write to it; see [Which dir](../util/15-compile-cache.md#which-dir).
- `NODE_COMPILE_CACHE=<dir>` puts the cache in a folder of your choice. Make sure that only the app's user can write to it: Node trusts what it finds there. `NODE_DISABLE_COMPILE_CACHE=1` turns the cache off.
- Node keys entries by file content and Node version, so a changed file is compiled again. Do not call Node's own `module.enableCompileCache()` without a folder: on Linux its default is a temp folder that every user shares.
- A container starts with an empty cache unless its image has one: set `NODE_COMPILE_CACHE` to a folder in the image and start the app once while you build the image.

## Related packages

- [`@spinajs/di`](../di/README.md): every service on these pages is registered, resolved and replaced here.
- [`@spinajs/configuration`](../configuration/README.md): the `http.*` keys and the `http.configuration` schema.
- [`@spinajs/validation`](../validation/README.md): `DataValidator` and `@Schema`, used to validate route arguments and, without type coercion, the `@RateLimit` options.
- [`@spinajs/exceptions`](../exceptions/README.md): the exceptions mapped to HTTP statuses; see [HTTP error mapping](../exceptions/03-http-error-mapping.md).
- [`@spinajs/fs`](../fs/README.md): file providers for uploads, file responses, response templates and the controller cache.
- [`@spinajs/templates`](../templates/README.md) and [`@spinajs/templates-pug`](../templates-pug/README.md): HTML rendering of responses and error pages.
- [`@spinajs/log`](../log/README.md): the `http` and `http.access` loggers, trace context and perf rollups.
- [`@spinajs/orm-http`](../orm-http/README.md): `@FromModel`, `@AsModel`, filtering and ORM-aware responses on top of these route arguments.
- [`@spinajs/http-swagger`](../http-swagger/README.md): serves an OpenAPI document of your controllers and a Swagger UI page.
- [`@spinajs/http-lazy-file-uploader`](../http-lazy-file-uploader/README.md): an uploader that moves files to their target storage in a background job.
- [`@spinajs/intl-http`](../intl-http/README.md): the `@Lang()` route argument and the language middleware.
- [`@spinajs/http-socket`](../http-socket/README.md): WebSocket handlers that reuse `ArgInputFilter`.
