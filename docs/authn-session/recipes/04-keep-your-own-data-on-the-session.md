# Keep your own data on the session

Remember a per-login choice, such as the warehouse a picker works in or the store a cashier opened, on the server side of the session. The cookie keeps carrying only the session id; the value lives in the store row, comes back with every restore and ends with the session.

## When to use

- A value belongs to this login on this device, not to the user account: the chosen warehouse, a cash drawer, a draft cart.
- A route needs the value on every request without a database lookup of its own.
- An app-level privilege granted for the rest of the login must survive across instances.

## What you need

- Packages: `@spinajs/authn-session`, `@spinajs/authn` (`sessionKey`), `@spinajs/authn-http` (route arguments and policies), `@spinajs/http`.
- A signed-in caller: the `Authenticated` policy of `@spinajs/authn-http`.

## Steps

1. Define a typed key with `sessionKey(name, decode)`. `decode` turns whatever the store returns into your type, or `undefined`.
2. Write the value with `SessionIssuer.set(handle, key.name, value)`. Take the handle from the `@AuthnSession()` route argument.
3. Read it with `@FromSession(key.name)` and decode it with the key, or with `session.get(key)` on a restored `Session`.

```ts sample
import '@spinajs/authn-session';
import '@spinajs/authn-http';
import { Authenticated, AuthnSession, FromSession } from '@spinajs/authn-http';
import { SessionIssuer, sessionKey } from '@spinajs/authn/contracts';
import type { SessionHandle } from '@spinajs/authn/contracts';
import { Autoinject } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, Param, Policy, Put } from '@spinajs/http';

export const Warehouse = sessionKey('Warehouse', (raw) => (typeof raw === 'string' && /^WH-\d{3}$/.test(raw) ? raw : undefined));

@BasePath('picking')
@Policy(Authenticated)
export class PickingController extends BaseController {
  @Autoinject(SessionIssuer)
  protected Sessions!: SessionIssuer;

  @Put('warehouse/:code')
  public async chooseWarehouse(@AuthnSession() handle: SessionHandle, @Param({ type: 'string', pattern: '^WH-[0-9]{3}$' }) code: string) {
    await this.Sessions.set(handle, Warehouse.name, code);
    return new Ok({ warehouse: code });
  }

  @Get('warehouse')
  public async currentWarehouse(@FromSession(Warehouse.name) raw: unknown) {
    return new Ok({ warehouse: Warehouse.decode(raw) ?? null });
  }
}
```

## How it works

- `set` writes this one entry into the stored row through the store's update-only `touch`, then checks that the row still exists. A session revoked in the meantime stays revoked, and `set` throws `InvalidOperation('Unknown or expired session')`.
- The next `restore` builds a `Session` whose `data` holds every entry except the issuer's own `authn:` entries. `AuthnMiddleware` puts it in `req.storage.AuthnSession`, where `@FromSession()` reads it.
- Persistent stores serialize `Data` with the [session data codec](../06-session-data-codec.md): plain JSON values, `Map`, `Set` and luxon `DateTime` come back as they were written.
- `rotate`, `elevate` and `reissue` copy the data to the new id, so it survives a role switch and the second factor.

See [Issuing and restoring sessions](../01-issuing-and-restoring-sessions.md) and the [Session contract](../../authn/08-session-contract.md).

## Variations

- **Typed reads everywhere.** Register a `Session` subclass with getters (`session.warehouse` instead of decoding in each route). See [Custom session class](../08-custom-session-class.md).
- **A new session id after an app-level privilege change.** Rotate the session, store the entry under the new id and send the new cookie, so a cookie copied before the change does not carry the privilege:

  ```ts sample
  import '@spinajs/authn-session';
  import '@spinajs/authn-http';
  import { Authenticated, AuthnSession, SessionCookies } from '@spinajs/authn-http';
  import { SessionIssuer, sessionKey } from '@spinajs/authn/contracts';
  import type { SessionHandle } from '@spinajs/authn/contracts';
  import { Autoinject } from '@spinajs/di';
  import { BaseController, BasePath, Ok, Policy, Post } from '@spinajs/http';

  const DrawerOpen = sessionKey('DrawerOpen', (raw) => raw === true);

  @BasePath('till')
  @Policy(Authenticated)
  export class TillController extends BaseController {
    @Autoinject(SessionIssuer)
    protected Sessions!: SessionIssuer;

    @Autoinject(SessionCookies)
    protected Cookies!: SessionCookies;

    @Post('open')
    public async openDrawer(@AuthnSession() handle: SessionHandle) {
      const next = await this.Sessions.rotate(handle);
      await this.Sessions.set(next, DrawerOpen.name, true);
      return new Ok({ drawerOpen: true }, { Coockies: [this.Cookies.set(next)] });
    }
  }
  ```

- **Outside a route.** Resolve `SessionIssuer` from DI and call `set` with any handle you hold, as in [Remember the warehouse a picker works in](../01-issuing-and-restoring-sessions.md#remember-the-warehouse-a-picker-works-in).

## Pitfalls

- **Reserved keys.** `set` throws `InvalidArgument` for a key that starts with `authn:` and for `Subject`, `State` and `Impersonator`. Data can never change who the session belongs to or its assurance.
- **The current request does not see the write.** A restored `Session` is a snapshot. Use the value you just wrote; the next request reads it from the store.
- **A session can outlive a deployment.** An entry written by an older version of your application, or a JS `Date` stored by an older version of this package (an ISO string), can have another shape. Decode defensively.
- **Pending sessions.** `@AuthnSession()` and `@FromSession()` also see a session that still waits for its second factor. Guard the route with `Authenticated`.
- **`rotate` before `set`, not after.** When `rotate` fails, nothing was stored yet, so the old id never carries the privilege.
- **`set` counts as activity.** Its `touch` renews the deadline of an active session like a request does.
- **Account data in the session.** A value that must follow the user to every device belongs on the user, not on one session. See [Store your own data on a user](../../users/recipes/03-store-your-own-data-on-a-user.md).

## See also

- [Issuing and restoring sessions](../01-issuing-and-restoring-sessions.md)
- [Custom session class](../08-custom-session-class.md)
- [Route arguments](../../authn-http/06-route-arguments.md)
- [Session data codec](../06-session-data-codec.md)
- [Sign a user out on other devices or everywhere](03-sign-out-other-devices-or-everywhere.md)
