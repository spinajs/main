# Migrating from Express

`@spinajs/http` runs on Express 5, so an Express app can move in small steps: mount the existing routers inside a SpinaJS server, then replace one router at a time with a controller. Requests reach both through the same server middlewares, so the old routes keep working while the new ones arrive.

## Concept map

| Express | SpinaJS |
| --- | --- |
| `express.Router()` | A class extending `BaseController` with `@BasePath('users')` |
| `app.get(path, fn)` | `@Get(path)` on a controller method; also `@Post`, `@Put`, `@Patch`, `@Del`, `@Head` |
| `req.params`, `req.query`, `req.body` | `@Param()`, `@Query()`, `@Body()` parameters, converted to their declared types and validated |
| Manual validation | With a manifest, the parameter's TypeScript type is the schema; JSDoc tags add limits |
| `res.json()`, `res.status(404)` | Return a response object: `Ok`, `Created`, `NotFound`, `Redirect`, … |
| `app.use(fn)` | A `ServerMiddleware` for every request, a `RouteMiddleware` with `@Middleware` for some routes |
| An authentication middleware | `AuthnMiddleware` from `@spinajs/authn-http`, and `@Policy(Authenticated)` on the routes |
| `(err, req, res, next)` | The error map: `@HandleException` maps an error class to a response; bodies are `application/problem+json` |
| `express.static(dir)` | `http.Static` entries, served by the `StaticFiles` server middleware |
| `app.listen(port)` | `HttpServer.start()` on `http.port` |

## Before and after

The Express route reads and checks its input by hand:

```ts sample
// src/routes/users.ts (Express)
import express from 'express';

interface User {
  id: number;
  name: string;
  email: string;
}
declare function findUser(id: number): Promise<User | undefined>;
declare function createUser(name: string, email: string): Promise<User>;

export const users = express.Router();

users.get('/:id', async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    res.status(400).json({ error: 'id must be an integer' });
    return;
  }
  const user = await findUser(id);
  if (!user) {
    res.status(404).json({ error: `user ${id} not found` });
    return;
  }
  res.json(user);
});

users.post('/', async (req, res) => {
  const { name, email } = req.body ?? {};
  if (typeof name !== 'string' || name.length === 0 || typeof email !== 'string' || !email.includes('@')) {
    res.status(400).json({ error: 'name and email are required' });
    return;
  }
  res.status(201).json(await createUser(name, email));
});
```

The controller declares its input; the checks come from the types:

```ts sample
// src/controllers/users.ts (SpinaJS)
import { ResourceNotFound } from '@spinajs/exceptions';
import { BaseController, BasePath, Body, Created, Get, Ok, Param, Post, Public } from '@spinajs/http';

interface User {
  id: number;
  name: string;
  email: string;
}
declare function findUser(id: number): Promise<User | undefined>;
declare function createUser(name: string, email: string): Promise<User>;

export class CreateUser {
  /** @minLength 1 */
  public name: string;

  /** @format email */
  public email: string;

  constructor(data: Partial<CreateUser>) {
    Object.assign(this, data);
  }
}

@BasePath('users')
@Public('open, as the Express routes were')
export class UsersController extends BaseController {
  @Get(':id')
  public async get(@Param({ type: 'integer', minimum: 1 }) id: number) {
    const user = await findUser(id);
    if (!user) throw new ResourceNotFound(`user ${id} not found`);
    return new Ok(user);
  }

  @Post()
  public async create(@Body() input: CreateUser) {
    return new Created(await createUser(input.name, input.email));
  }
}
```

An `id` that is no positive integer, or a body that breaks `CreateUser`, is answered with a 400 `application/problem+json` before the method runs. A plain `@Param() id: number` checks only that the value is numeric (`7.5` passes); the schema `{ type: 'integer', minimum: 1 }` is the `Number.isInteger` of the Express code. The thrown `ResourceNotFound` becomes a 404 problem document too; a returned `new NotFound(...)` would be plain JSON. `@Public` states that the routes are open on purpose; `spinajs doctor` reports a route that has no access decorator.

> [!WARNING]
> Validation from types needs a manifest. Run `spinajs build`, and start the app with `system.manifest.mode` `prefer` or `require`. Without a manifest scalar arguments keep their default checks, but a DTO class is built without validation; use `@Schema` on the DTO there. See [Validation from the manifest](../http/04-route-arguments.md#validation-from-the-manifest).

## Keep your Express middleware

Existing middleware has three places to go:

- **Raw handlers that must run first,** before every server middleware, go into `http.middlewares`. The list replaces the defaults, so spread `defaultMiddlewares()` to keep the shipped `helmet`:

  ```ts sample
  // src/config/http.ts
  import type { RequestHandler } from 'express';
  import { defaultMiddlewares } from '@spinajs/http';

  const appHeader: RequestHandler = (_req, res, next) => {
    res.setHeader('x-app', 'billing');
    next();
  };

  export default {
    http: {
      middlewares: [...defaultMiddlewares(), appHeader],
    },
  };
  ```

- **A third-party handler at a chosen place** among the server middlewares: return it from `handler()` of a `ServerMiddleware`, and pick its `Order`. 4.8 runs it after the CSRF guard (4) and static files (4.5), before authentication (5); see the [request timeline](../http/15-server-middlewares.md#request-timeline).

  ```ts sample
  // src/http/legacy-session.ts
  import { Injectable } from '@spinajs/di';
  import { ServerMiddleware } from '@spinajs/http';
  import type { RequestHandler } from 'express';

  declare const legacySession: RequestHandler;

  @Injectable(ServerMiddleware)
  export class LegacySession extends ServerMiddleware {
    constructor() {
      super();
      this.Order = 4.8;
    }

    public handler(): RequestHandler {
      return legacySession;
    }
  }
  ```

- **Whole routers** that you have not moved yet: mount them from a subclass of `HttpServer`, after `super.resolve()`.

  ```ts sample
  // src/server.ts
  import { DI } from '@spinajs/di';
  import { HttpServer } from '@spinajs/http';
  import express from 'express';

  declare const usersRouter: express.Router;
  declare const reportsRouter: express.Router;

  export class LegacyHttpServer extends HttpServer {
    public async resolve(): Promise<void> {
      await super.resolve();
      this.use(usersRouter);
      this.use(reportsRouter);
    }
  }

  DI.register(LegacyHttpServer).as(HttpServer);
  ```

  Import this module in the app entry before anything resolves `HttpServer`.

> [!NOTE]
> The old routers answer first. `HttpServer.resolve()` mounts them, and `Controllers.resolve()` mounts the controllers router after it, so for a path both handle, the Express route wins; a path only a controller handles reaches the controller. They run after every server middleware, so they get the request id, the parsed body, the CSRF guard and, with `@spinajs/authn-http`, the authenticated principal, like the controllers. See [HTTP server](../http/01-http-server.md#how-it-works), steps 5 to 8.

## Move one router at a time

1. Mount every existing router in `LegacyHttpServer`, as above, and start the app through SpinaJS. Nothing changes for clients yet.
2. Pick the router with the fewest dependencies and list its routes, their inputs and their status codes.
3. Write a controller with the same paths, a DTO class per request body, and the services the handlers used, injected with `@Autoinject()`.
4. Run `spinajs build`, so the new routes validate their arguments from the types.
5. Unmount the old router from `LegacyHttpServer.resolve()`: its paths now reach the controller. Run your tests, and check the error bodies: they are `application/problem+json` now.
6. Repeat with the next router. When none is left, delete `LegacyHttpServer` and its registration.

## See also

- [Controllers and routing](../http/02-controllers-and-routing.md).
- [Route arguments](../http/04-route-arguments.md) and [responses](../http/10-responses.md).
- [Server middlewares](../http/15-server-middlewares.md) and [route middlewares](../http/14-route-middlewares.md).
- [Error handling](../http/11-error-handling.md).
