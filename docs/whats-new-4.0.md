# What is new in 4.0

**SpinaJS 4.0. A build step that reads your types.**

SpinaJS 4.0 adds a build step. `spinajs build` reads your TypeScript and writes a manifest, `app.manifest.json`: a list of what the app contains. Request validation, a typed client, API documents and checks of the wiring are all made from that file. To ship an app with it, see [From build to a running app](build-to-running-app.md).

Do you have a 3.x app? Start with [Run the upgrade](codemods/01-run-the-upgrade.md).

## The tour

### Manifest and compiler

`spinajs build` lists the controllers, routes, services, models, schedules, commands, migrations and socket contracts of your app and of the `@spinajs/*` packages it uses, with JSON Schemas made from your types. The compiler reads your code without running it. An app that uses the manifest reads these lists at boot instead of scanning folders. The manifest is optional: `system.manifest.mode` is `off` by default, and `prefer` in an app that `npm create spinajs` writes. `spinajs manifest:diff` compares two manifests and lists the changes that can break a client of your API.

```sh
npx spinajs build                                  # writes app.manifest.json
SPINAJS_MANIFEST_MODE=prefer node lib/index.js     # boots from it
```

Read more: [`@spinajs/manifest`](manifest/README.md)

### Doctor

`spinajs doctor` reads the manifest and reports mistakes that would otherwise show up at run time: an injected token nothing registers, a dependency cycle, two routes with the same path, a route that does not say who may call it. A route that is open on purpose says why with `@Public('<reason>')`.

```sh
spinajs build
spinajs doctor                       # text, fails on errors
spinajs doctor --format github       # GitHub Actions annotations
spinajs doctor --fail-on warning     # also fails on warnings of the app
```

Read more: [spinajs doctor](compiler/doctor.md)

### Validation from TypeScript types

With a manifest in use, a route argument without a schema of its own is checked against the schema derived from its type. A bad body answers 400 and the action does not run. Limits that a type cannot say come from JSDoc tags. An explicit `@Schema` still wins, and it can now be a Standard Schema object, for example from zod.

```ts title="src/dto/create-user.ts"
export class CreateUser {
  /**
   * @minLength 1
   * @maxLength 80
   */
  public name: string;

  /** @format email */
  public email: string;

  public newsletter?: boolean;

  constructor(data: Partial<CreateUser>) {
    Object.assign(this, data);
  }
}
```

Read more: [Validation from types](examples/04-validation-from-types.md)

### Generators

Each generator is a `spinajs` command that reads the manifest and writes a file. Install only the packages you use: `@spinajs/openapi`, `@spinajs/asyncapi` or `@spinajs/client`. The configuration paths need `@spinajs/compiler`, which the build uses too.

```sh
spinajs generate:openapi         # openapi.json, OpenAPI 3.1
spinajs generate:asyncapi        # asyncapi.json, AsyncAPI 3.0
spinajs generate:client          # src/generated/client.ts, typed HTTP client and socket contracts
spinajs generate:config-types    # src/spinajs-config.d.ts, typed paths for Configuration.get()
```

Read more: [Command reference](cli/08-command-reference.md#generateopenapi)

### Typed client

`spinajs generate:client` writes a client with one method per route, typed from your controllers. It uses `fetch`, runs in browsers and in Node, and throws `ProblemError` for every reply that is not 2xx. Flags add React Query and SWR hooks, zod schemas for forms, and mocks.

```ts
import { ProblemError } from '@spinajs/client/runtime';
import { createAppClient } from './generated/client.js';

const api = createAppClient({ baseUrl: 'https://api.example.com' });

try {
  const user = await api.users.get(7); // UsersController.get(@Param() id: number)
  console.log(user.email);
} catch (err) {
  if (err instanceof ProblemError) console.error(err.status, err.problem.title);
  else throw err;
}
```

Read more: [`@spinajs/client`](client/README.md)

### Socket contracts

One TypeScript type describes the commands and events of a socket, and `defineContract` turns it into a value that the server and the client share. With a manifest in use, the server compares its handlers with the contract at boot and checks each incoming payload before the handler runs. A bad payload answers `invalid_argument`. In `require` mode a handler that does not match stops the boot; in `prefer` it logs a warning.

```ts title="src/sockets/docs.ts"
import { Authenticated } from '@spinajs/authn-http/socket';
import { BaseSocketController, Command, Payload, SocketController, SocketPolicy } from '@spinajs/http-socket';
import { DOCS } from '../contract.js';

@SocketController('docs', { contract: DOCS })
@SocketPolicy(Authenticated)
export class DocsSocket extends BaseSocketController {
  @Command('open')
  public async open(@Payload() req: { id: string }) {
    return { id: req.id, title: 'Release notes', revision: 3 };
  }
}
```

Read more: [Socket contract](examples/10-socket-contract.md)

### Testing

`@spinajs/testing` boots your app for a test and puts the DI container back afterwards, so tests do not see each other's services. With the option `contractTesting`, it also checks JSON responses against the return types of your handlers, and a response that does not match fails the test.

```ts
import { useTestApp } from '@spinajs/testing';
import { expect } from 'chai';

describe('my service', () => {
  const app = useTestApp({ config: { app: { name: 'spec' } } });

  it('reads configuration', () => {
    expect(app().config.get('app.name')).to.equal('spec');
  });
});
```

Read more: [`@spinajs/testing`](testing/README.md)

### Errors are problem+json

An error thrown in a route answers `application/problem+json` (RFC 9457) with `type`, `title`, `status`, `detail`, `instance` and, when present, `code` or `errors`. Other fields of the exception stay on the server unless its class lists them in `problemFields`. In production an error without a mapping answers 500 and hides its message. Guards that refuse a request before routing, such as the CSRF guard, keep a body of their own.

```ts
import { Forbidden, ResourceNotFound } from '@spinajs/exceptions';

/** 404 */
export class OrderNotFound extends ResourceNotFound {
  public static problemFields = ['orderId'];

  constructor(public readonly orderId: number) {
    super(`order ${orderId} not found`);
  }
}

/** 403, with a documented problem type */
export class OrderAlreadyShipped extends Forbidden {
  public static problemType = 'https://errors.example.com/order-shipped';
  public static problemFields = ['orderId', 'shippedAt'];

  constructor(
    public readonly orderId: number,
    public readonly shippedAt: string,
  ) {
    super(`order ${orderId} was shipped on ${shippedAt} and cannot change`);
  }
}
```

Read more: [Return consistent API errors](http/recipes/02-return-consistent-errors.md)

### One middleware contract

Route middlewares and server middlewares now have the same optional hooks: `onBefore`, `onAfter`, `onFinish` and `onAround`. `onBefore` can answer the request itself, and `onAfter` sees every reply the framework sends, errors included. The setting `http.routes.middlewares` puts a route middleware on every route of the app.

```ts
import { BaseController, BasePath, Get, IMiddlewareContext, Middleware, NoContent, Ok, Response, RouteMiddleware } from '@spinajs/http';

/** Answers a probe from the load balancer without running the route. */
export class ProbeShortcut extends RouteMiddleware {
  public async onBefore({ req }: IMiddlewareContext): Promise<void | Response> {
    if (req.headers['x-probe'] === '1') return new NoContent(null);
  }
}

@BasePath('status')
@Middleware(ProbeShortcut)
export class StatusController extends BaseController {
  @Get()
  public index() {
    return new Ok({ up: true });
  }
}
```

Read more: [Route middlewares](http/14-route-middlewares.md)

### Config arrays replace

An array in your config files replaces the array a package ships, as a single value does. A few lists that several packages fill, such as `system.dirs.*`, still add up. Check `http.middlewares` when you upgrade: a list of your own drops the shipped `helmet` unless it starts with `...defaultMiddlewares()`.

```js
// @spinajs/http-socket ships  http: { socket: { transports: ['websocket', 'polling'] } }
// config/http.js
export default {
  http: { socket: { transports: ['websocket'] } }, // ['websocket']
  system: { dirs: { controllers: ['./lib/controllers'] } }, // added to the controller dirs of every package
};
```

Read more: [Arrays](configuration/01-configuration-service.md#arrays)

### Decorator metadata is optional

With a manifest in use, an app can compile with `emitDecoratorMetadata` off. The build records the types of route arguments and of `@Autoinject()` properties, and the app reads them from the manifest. Keep `experimentalDecorators` on.

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": false
  }
}
```

Read more: [Building without decorator metadata](manifest/06-building-without-decorator-metadata.md)

### Durable workflows

`@spinajs/workflow` runs long processes on the app's own database. Steps, sleeps and signals are written to a journal, so a workflow continues where it stopped after a restart. When the workflow fails, `compensate` undoes the steps that ran. A step runs at least once; the ORM writes of a transactional step, on the connection of the workflow, are saved exactly once.

```ts
import { Workflow, WorkflowDefinition, type WorkflowContext } from '@spinajs/workflow';

interface Order { id: string; amount: number }

@Workflow('order')
export class OrderWorkflow extends WorkflowDefinition<Order, string> {
  public async run(ctx: WorkflowContext<Order>): Promise<string> {
    const charge = await ctx.step('charge', () => ({ chargeId: `ch-${ctx.input.id}` }), { compensate: async () => undefined });
    await ctx.sleep('1h', 'cool-off');
    const approval = await ctx.waitForEvent<{ ok: boolean }>('approved', { timeout: '3d', permission: 'orders:approve' });
    if (!approval?.payload.ok) ctx.fail('not approved');
    return charge.chargeId;
  }
}
```

Read more: [`@spinajs/workflow`](workflow/README.md)

### Custom fields

`@spinajs/custom-fields` lets the users of an app add fields to its models at run time. Mark a model with `@CustomFields()`: a field then has a type, labels per language and rules, and its values are checked when a row is stored. With `@spinajs/custom-fields-http` a list filters, sorts and searches by these fields, and routes read and change them. With `@spinajs/tenancy-orm/custom-fields` each tenant has its own. A new field needs no migration.

Read more: [Add custom fields to a model](recipes/14-add-custom-fields-to-a-model.md)

### ESM and Node 24

Every package is an ES module and needs Node.js 24.11 or later; the CommonJS builds of 3.x are gone. Your app needs `"type": "module"` in `package.json`, `.js` at the end of relative imports, and the two `tsconfig.json` options of the sample. In a 3.x app, `spinajs upgrade --to 4` rewrites the old import paths and the CommonJS switch in config files. At middleware hooks and `@HandleException` it only writes a TODO comment: you change that code yourself.

```json
{
  "compilerOptions": {
    "module": "nodenext",
    "moduleResolution": "nodenext"
  }
}
```

Many names that Node, a library or another SpinaJS function replaces are gone. `spinajs upgrade` marks the imports of those on [Removed names](codemods/04-removed-names.md), and the page says what to write instead.

Read more: [`@spinajs/codemods`](codemods/README.md)

### Queue client ids

`<app.name>-<APP_ENV>-<connection name>` is now the client id of every STOMP connection and the connection name of every AMQP one, also for a subclass of the client. The default of `app.name` is `spinajs`, where 3.x used `no-app`. ActiveMQ keeps durable topic subscriptions under the client id, so a changed id leaves the waiting messages in the old subscription. When you consume a topic durably over STOMP and do not set `app.name`, or use a subclass, set `clientId` to the old id before the upgrade:

```ts
// config/queue.ts
export default {
  queue: {
    connections: [{ service: 'StompQueueClient', name: 'activemq', host: 'ws://activemq:61614/ws', clientId: 'no-app-production-activemq' }],
  },
};
```

Read more: [Client id](queue-stomp-transport/05-client-id.md#upgrading-from-3x)

## Known limits in 4.0

**What 4.0 does not do yet.**

- **Derived validation reads types, not runtime code.** A model from a dependency package derives to an open object, which accepts undeclared fields. A nested class whose `@Schema` the compiler cannot evaluate accepts anything.
- **`await import()` is not followed.** A class that only such a call loads gets a `CMP006` warning, although it still runs.
- **A manifest does not notice newer source code.** In `prefer` and `require`, a class added after the last build is not loaded and a changed type is checked against its old schema. Build after each change.
- **No promise about boot time.** This release does not say how fast an app starts, with or without a manifest.
