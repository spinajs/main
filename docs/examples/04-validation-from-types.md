# Validation from types

A request body checked against the TypeScript type of the route argument, with limits from JSDoc tags and no schema written by hand. Packages: `@spinajs/http`, `@spinajs/cli` and `@spinajs/compiler` (build time).

## The code

```ts sample title="src/dto/create-user.ts"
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

```ts sample title="src/controllers/users.ts"
import { BaseController, BasePath, Body, Created, Post, Public } from '@spinajs/http';
import { CreateUser } from '../dto/create-user.js';

@BasePath('users')
@Public('open sign-up form')
export class UsersController extends BaseController {
  @Post('/')
  public create(@Body() input: CreateUser) {
    return new Created({ name: input.name, email: input.email });
  }
}
```

```ts sample title="src/config/system.ts"
import { join } from 'node:path';

export default {
  system: {
    dirs: { controllers: [join(process.cwd(), 'lib', 'controllers')] },
    manifest: { mode: 'prefer' },
  },
};
```

> [!NOTE]
> Validation from types runs only with a manifest, in `prefer` or `require` mode. Run `spinajs build` after you change a DTO: the schema is derived at build time, and a stale manifest checks the old type. In production start the app with `SPINAJS_MANIFEST_MODE=require`, so a missing manifest stops the boot instead of turning validation off.

`POST /users` with `{ "name": "Ada", "email": "ada@example.com" }` answers 201. With `{ "name": "", "email": "ada" }` it answers 400 `application/problem+json`:

```json
{
  "type": "about:blank",
  "title": "Validation Failed",
  "status": 400,
  "detail": "validation error",
  "instance": "/users",
  "errors": [
    { "instancePath": "/name", "schemaPath": "#/properties/name/minLength", "keyword": "minLength", "params": { "limit": 1 }, "in": "body" },
    { "instancePath": "/email", "schemaPath": "#/properties/email/format", "keyword": "format", "params": { "format": "email" }, "in": "body" }
  ]
}
```

Every failed rule is listed. An item names the rule (`keyword`), the path inside the argument (`instancePath`) and where the argument came from (`in`), never the value.

## What happens

1. `spinajs build` (`@spinajs/compiler`) reads `CreateUser` and writes its JSON Schema into `app.manifest.json`: `name` and `email` required, `newsletter` optional, the tags as `minLength`, `maxLength` and `format`.
2. At boot, `system.manifest.mode: 'prefer'` loads the manifest when the file exists; each derived schema in use is compiled once, when the controller registers its routes.
3. On a request, the JSON body is checked as sent, before `new CreateUser(value)` builds the argument. A JSON body is never coerced: `"newsletter": "yes"` fails the `boolean` field.
4. A failure throws `ValidationFailed`, which the error handler answers as 400 `application/problem+json`. The action does not run.
5. An explicit `@Schema` on the class, when present, wins and the tags are not used.

## Next

- [DTO constraints with JSDoc tags](../validation/09-dto-constraints-jsdoc.md): every tag and the formats.
- [Validation from the manifest](../http/04-route-arguments.md#validation-from-the-manifest): which arguments, coercion of query and path values, closed objects.
- [Error handling](../http/11-error-handling.md#problem-bodies): the problem body.
- [Model and query](05-model-and-query.md): store the user.
