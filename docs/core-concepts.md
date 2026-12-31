# Core concepts

Four ideas explain most of a SpinaJS app: a container that builds your services, one configuration tree, decorators that a build turns into a manifest (a JSON list of what the app contains), and errors that become HTTP answers. This page covers each one in short and links to the full page.

## How an app starts

`src/app.ts` of a generated app is the whole boot order:

```ts title="src/app.ts"
import '@spinajs/log';
import { Bootstrapper, DI } from '@spinajs/di';
import { Configuration } from '@spinajs/configuration';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';

export async function startApp(): Promise<HttpServer> {
  for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
    await bootstrapper.bootstrap();
  }
  await DI.resolve(Configuration);
  await DI.resolve(fsService);
  await DI.resolve(Controllers);

  const server = await DI.resolve(HttpServer);
  await server.start();
  return server;
}
```

1. **Imports register.** Importing a package runs its decorators, which put its services into the container, and registers the schema of the package's configuration. Nothing is built yet.
2. **Bootstrappers run.** A `Bootstrapper` is a package's startup hook. Typically it replaces a service or adds a process handler.
3. **The configuration loads.** It decides if the app uses the manifest, merges the config files and checks the result. A wrong value stops the start here.
4. **The file service** starts. The HTTP server needs at least one file provider, a named place to store files such as a folder on disk.
5. **The controllers load**, from the manifest or from the folders the setting `system.dirs.controllers` lists.
6. **The server starts** and accepts requests.

An app with a database resolves `Orm` before the controllers. It refuses to start while a migration is pending.

On `SIGINT` or `SIGTERM`, `src/index.ts` stops the server and calls `DI.dispose()`, which calls `dispose()` on the services the container built. More: [Service lifecycle](di/10-service-lifecycle.md).

**One process runs one app.** Several packages keep their services in the root container of the process, among them `@spinajs/http`, `@spinajs/fs` and `@spinajs/orm`. Start a second process for a second app. In tests, run apps [one after the other](testing/recipes/01-fresh-app-per-test.md), or [side by side](testing/recipes/03-apps-side-by-side.md) when they use none of these packages.

## Dependency injection

The container builds your classes and hands them what they need. A class asks for a type, often an abstract one, and gets the implementation registered for it.

```ts title="src/services/password-hasher.ts"
import { randomBytes, scryptSync } from 'node:crypto';
import { Injectable } from '@spinajs/di';

export abstract class PasswordHasher {
  public abstract hash(password: string): string;
}

@Injectable(PasswordHasher)
export class ScryptHasher extends PasswordHasher {
  public hash(password: string): string {
    const salt = randomBytes(16).toString('hex');
    return `${salt}:${scryptSync(password, salt, 32).toString('hex')}`;
  }
}
```

The service that uses it names only the abstract class:

```ts title="src/services/signup.ts"
import { Autoinject, Injectable } from '@spinajs/di';
import { PasswordHasher } from './password-hasher.js';

@Injectable()
export class SignupService {
  @Autoinject()
  protected Hasher: PasswordHasher;

  public signup(email: string, password: string) {
    return { email, passwordHash: this.Hasher.hash(password) };
  }
}
```

- **Register** with `@Injectable(Key)` or `DI.register(Class).as(Key)`. It takes effect when the module is imported, so import `password-hasher.ts` somewhere, for example in `src/app.ts`.
- **The last registration wins.** Register your class under the same key to replace a service, also one of a package.
- **One instance by default.** A class is a singleton unless a decorator such as `@NewInstance()` says otherwise.
- **A key can hold a list.** `Array.ofType(Key)` gives every registered implementation. Packages use this for plugins; the boot order above uses it for bootstrappers.
- **Setup and cleanup.** An `AsyncService` has a `resolve()` the container awaits before it hands the service out, and a `dispose()` for shutdown.

More: [`@spinajs/di`](di/README.md), [Registering services](di/01-registering-services.md), [Injection decorators](di/03-injection-decorators.md), [Lifetimes](di/04-lifetimes.md).

## Configuration

All settings are one tree. Each file in `src/config/` exports a part of it, and any class reads a value by its path:

```ts title="src/config/mailer.ts"
import '../env.js';

export default {
  mailer: {
    fromAddress: 'billing@example.com',
    replyTo: process.env.MAILER_REPLY_TO ?? 'support@example.com',
  },
};
```

```ts title="src/services/mailer.ts"
import { Config } from '@spinajs/configuration';
import { Injectable } from '@spinajs/di';

@Injectable()
export class Mailer {
  @Config('mailer.fromAddress', { defaultValue: 'no-reply@localhost' })
  protected FromAddress: string;

  @Config('mailer.replyTo')
  protected ReplyTo: string;

  public envelope(to: string) {
    return { from: this.FromAddress, replyTo: this.ReplyTo, to };
  }
}
```

- **Your value wins.** Every `@spinajs/*` package brings defaults; your files are merged over them.
- **One file per environment.** `mailer.prod.ts` is loaded over `mailer.ts` when `APP_ENV` is `prod` or `production`. Without `APP_ENV` and `NODE_ENV` the environment is `development`.
- **Environment variables** are read in a config file, as `MAILER_REPLY_TO` above. Import `../env.js` in each file that does this: it loads `.env`.
- **Checked at start.** Packages register a schema for their section. A value that does not fit stops the start with a message that names it.
- **Your section needs a schema too.** Without one `npm run doctor` fails with [CFG001](compiler/diagnostics/CFG001.md) for the `mailer` paths above. [Give your module a validated config section](configuration/recipes/01-validated-config-section.md) shows how to register it.
- **Resolve it first.** Reading a `@Config` property before the configuration is resolved throws.

More: [`@spinajs/configuration`](configuration/README.md), [Environments](configuration/02-environments.md), [Schema validation](configuration/06-schema-validation.md), [Keep secrets out of files](configuration/recipes/03-keep-secrets-out-of-files.md).

## Decorators and the manifest

You describe an app with decorators and types: `@Get('/')` makes a method a route, `@Body() dto: CreateTodoDto` takes the request body, `@Model('todos')` maps a class to a table. `spinajs build` reads them from your source, without running it, and writes `app.manifest.json`.

| The manifest is used by | For |
| --- | --- |
| The app at start | The list of controllers, migrations, schedules and commands to load, with no folder scan |
| Request validation | JSON Schemas made from the types and JSDoc tags of route arguments |
| `spinajs doctor` | Finding routes without an access rule, services nobody registered and settings without a schema, before the app runs |
| `spinajs generate:openapi`, `generate:client` | An OpenAPI document and a typed client |
| `spinajs manifest:diff` | Finding breaking changes between two builds |

`system.manifest.mode`, or the variable `SPINAJS_MANIFEST_MODE`, says how the app uses it:

| Mode | At start | Use it |
| --- | --- | --- |
| `off` | Ignores the manifest and scans the folders. The framework default. | An app that does not run `spinajs build` |
| `prefer` | Uses the manifest. Scans when the file is missing or edited. Generated apps set this. | Development |
| `require` | Uses only the manifest. A missing or edited one stops the start. | Production |

> [!WARNING]
> The manifest is a snapshot. In `prefer` and `require` the app does not load a controller you added after the last build, and it checks request bodies against the old types. Run `npm run build` after each change.

More: [`@spinajs/manifest`](manifest/README.md), [What the build records](compiler/02-extracted-sections.md), [spinajs doctor](compiler/doctor.md), [DTO constraints with JSDoc tags](validation/09-dto-constraints-jsdoc.md).

## A request, end to end

1. **Server middlewares** run on every request, ordered by their `Order`: cookie parser, client address, body parsers, CSRF guard, authentication.
2. **The route** is matched; its policies and `@Access` rules run. A refusal answers 401 or 403 and the action does not run.
3. **Arguments** are read from the path, query, headers and body, converted to the parameter types and validated against the schemas derived from them.
4. **Your action** runs, with the services the container injected into the controller.
5. **The answer** is the response object the action returns (`Ok`, `Created`, `NotFound`, …), or, for a thrown error, an `application/problem+json` body.

More: [Server middlewares](http/15-server-middlewares.md), [Policies](http/13-policies.md), [Route arguments](http/04-route-arguments.md), [Responses](http/10-responses.md).

## Errors and problem+json

Throw an exception that says what went wrong. Services need no HTTP code; the HTTP server turns the exception's class into a status:

```ts
import { InvalidArgument, ResourceNotFound } from '@spinajs/exceptions';

interface Invoice {
  id: number;
  total: number;
}

const invoices = new Map<number, Invoice>([[1, { id: 1, total: 120 }]]);

export function findInvoice(id: number): Invoice {
  if (!Number.isInteger(id) || id <= 0) {
    throw new InvalidArgument(`invoice id must be a positive integer, got ${id}`, 'id', 'INVALID_ID');
  }

  const invoice = invoices.get(id);
  if (!invoice) {
    throw new ResourceNotFound(`invoice ${id} does not exist`);
  }

  return invoice;
}
```

| Throw | Status |
| --- | --- |
| `InvalidArgument`, `BadRequest` | 400 |
| `AuthenticationFailed` | 401 |
| `Forbidden` | 403 |
| `ResourceNotFound` | 404 |
| `ResourceDuplicated` | 409 |
| Any class without a mapping | 500 |

A class of your own that extends one of these gets the same status. The body of an error thrown in a route is `application/problem+json` (RFC 9457):

```json
{ "type": "about:blank", "title": "Resource Not Found", "status": 404, "detail": "invoice 42 does not exist", "instance": "/invoices/:id" }
```

- `instance` is the path as the route declares it, not the value the client sent.
- A request that fails validation answers 400 with an `errors` list, one item per broken rule.
- In production a 500 hides its message from the client; the log keeps it.
- A few guards that run before the route, such as the CSRF guard, answer with a body of their own.

More: [Error handling](http/11-error-handling.md), [HTTP error mapping](exceptions/03-http-error-mapping.md), [Return consistent API errors](http/recipes/02-return-consistent-errors.md).

## Related

- [Getting started](getting-started.md): create an app and run it.
- [Project layout](project-layout.md): where each file goes.
- [How SpinaJS fits together](examples/README.md#how-spinajs-fits-together): the build, the boot and a request in one diagram.
