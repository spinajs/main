# REST controller

A controller with one route and the config that tells the server where controllers live.

## The code

```ts title="src/controllers/users.ts"
import { BaseController, BasePath, Get, Ok, Public } from '@spinajs/http';

@BasePath('users')
@Public('demo directory, no personal data')
export class UsersController extends BaseController {
  @Get('/')
  public list() {
    return new Ok([{ id: 1, name: 'Ada' }]);
  }
}
```

```ts title="src/config/http.ts"
export default { http: { port: 3000 } };
```

## Related

- [`@spinajs/http`](../http/README.md)
