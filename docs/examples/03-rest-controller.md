# REST controller

A controller with two routes, the config that tells the server where controllers live, and the entry that starts it. Packages: `@spinajs/http`, `@spinajs/di`, `@spinajs/configuration`, `@spinajs/fs`.

## The code

```ts sample title="src/controllers/users.ts"
import { BaseController, BasePath, Get, NotFound, Ok, Param, Public, Query } from '@spinajs/http';

const USERS = [
  { id: 1, name: 'Ada' },
  { id: 2, name: 'Grace' },
];

@BasePath('users')
@Public('demo directory, no personal data')
export class UsersController extends BaseController {
  @Get('/')
  public list(@Query() name?: string) {
    return new Ok(name ? USERS.filter((u) => u.name.startsWith(name)) : USERS);
  }

  @Get(':id')
  public get(@Param() id: number) {
    const user = USERS.find((u) => u.id === id);
    return user ? new Ok(user) : new NotFound({ message: `no user ${id}` });
  }
}
```

```ts sample title="src/config/system.ts"
import { join } from 'node:path';

export default {
  system: {
    dirs: {
      controllers: [join(process.cwd(), 'lib', 'controllers')],
    },
  },
  http: { port: 3000 },
};
```

```ts sample title="src/index.ts"
import { Configuration } from '@spinajs/configuration';
import { Bootstrapper, DI } from '@spinajs/di';
import { fsService } from '@spinajs/fs';
import { Controllers, HttpServer } from '@spinajs/http';

for (const bootstrapper of DI.resolve(Array.ofType(Bootstrapper))) {
  await bootstrapper.bootstrap();
}
await DI.resolve(Configuration);
await DI.resolve(fsService);
await DI.resolve(Controllers);

const server = await DI.resolve(HttpServer);
await server.start();
```

`GET /users/1` answers `200 {"id":1,"name":"Ada"}`; `GET /users/7` answers 404.

## What happens

1. The entry runs the bootstrappers of the imported packages, then loads the configuration, the file system service and the controllers.
2. `Controllers` lists every class exported by a file under `system.dirs.controllers` that extends `BaseController`, and mounts its routes under its `@BasePath`.
3. On `GET /users/1` the router picks `get()`. `@Param()` reads `id` from the path and converts it to the parameter's type, `number`.
4. The action returns a response object. `Ok` writes 200 with the JSON body; `NotFound` writes 404.
5. `@Public('…')` adds no check at run time. It records that the routes are open on purpose, so `spinajs doctor` does not report them as HTTP002 (a route with no `@Access`, `@Policy` or `@AllowAnonymous`).

## Next

- [`@spinajs/http`](../http/README.md): routing, route arguments, responses and server middlewares.
- [Validation from types](04-validation-from-types.md): a `POST` route whose body is checked against its TypeScript type.
- [Protect a route](06-protect-a-route.md): replace `@Public` with a permission.
