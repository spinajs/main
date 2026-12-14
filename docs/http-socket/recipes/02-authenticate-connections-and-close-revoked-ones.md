# Authenticate socket connections and close revoked ones

Turn the socket handshake into a principal, refuse connections without one, and close a live connection when its credential expires or is revoked. The example authenticates warehouse scanners by device token; the same seam serves API keys, tickets or any credential your app issues.

## When to use

- Clients that are not browser users (devices, services, kiosks) connect with a credential of your own.
- A socket stays open for hours, and a revoked credential must not keep it alive.
- Every socket of the app needs a signed-in caller, and anonymous handshakes must be refused before any handler runs.

## What you need

- Packages: `@spinajs/http-socket`, `@spinajs/authz` (`Principal`, `principalKey`), `@spinajs/di`, `@spinajs/exceptions`.
- Users who sign in with `@spinajs/authn` need no source of their own: the built-in `AuthnCredentialSource` reads `auth.token` from the handshake, and `import '@spinajs/authn-http/socket'` adds the session-cookie source ([Principal sources](../08-principal-sources.md)).

## Steps

1. Require a principal, re-check it every 30 seconds and allow the browser origins that may open a socket.

```ts
// src/config/sockets.ts
export default {
  http: {
    socket: {
      auth: { required: true, revalidateMs: 30_000 },
      cors: { origins: ['https://ops.example.com'] },
      transports: ['websocket'],
    },
  },
};
```

2. Write the principal source. `authenticate()` returns a `Principal`, `null` when the handshake carries none of your credentials, or throws to refuse it. `revalidate()` answers `'valid'`, `'invalid'` or `'unavailable'`.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { AuthenticationFailed } from '@spinajs/exceptions';
import type { Principal } from '@spinajs/authz';
import { ISocketHandshake, ISocketRevalidation, SocketPrincipalSource, SocketRevalidationResult } from '@spinajs/http-socket';

export interface Device {
  id: string;
  name: string;
  revoked: boolean;
  validUntil: Date;
}

@Injectable()
export class DeviceRegistry {
  protected devices = new Map<string, Device>([['dt-7f3a', { id: 'scanner-12', name: 'Cold store scanner 12', revoked: false, validUntil: new Date('2027-06-30') }]]);

  public async byToken(token: string): Promise<Device | undefined> {
    return this.devices.get(token);
  }

  public async revoke(deviceId: string): Promise<void> {
    for (const device of this.devices.values()) {
      if (device.id === deviceId) {
        device.revoked = true;
      }
    }
  }
}

@Injectable(SocketPrincipalSource)
export class DeviceTokenSource extends SocketPrincipalSource {
  public readonly name = 'device-token';
  public readonly order = 20;

  @Autoinject()
  protected Devices: DeviceRegistry;

  public async authenticate(handshake: ISocketHandshake): Promise<Principal | null> {
    const token = handshake.auth.deviceToken;
    if (typeof token !== 'string') {
      return null;
    }

    const device = await this.Devices.byToken(token);
    if (!device || device.revoked) {
      throw new AuthenticationFailed('unknown or revoked device token');
    }
    return this.principal(device);
  }

  public async revalidate(handshake: ISocketHandshake, principal: Principal, _check?: ISocketRevalidation): Promise<SocketRevalidationResult> {
    let device: Device | undefined;
    try {
      device = await this.Devices.byToken(String(handshake.auth.deviceToken));
    } catch {
      return 'unavailable';
    }

    if (!device || device.revoked || device.id !== principal.id) {
      return 'invalid';
    }
    return { status: 'valid', principal: this.principal(device) };
  }

  protected principal(device: Device): Principal {
    return Object.freeze({
      type: 'device',
      id: device.id,
      authenticated: true,
      source: this.name,
      attributes: Object.freeze({}),
      identity: { name: device.name },
      ceiling: { expiresAt: device.validUntil },
    });
  }
}
```

3. Close a device's sockets at once when it is revoked. Every authenticated connection joins the room `principal:<principalKey>`, on every instance with an adapter; disconnect each connection in it with the reason `unauthenticated`, so the client stops instead of reconnecting.

```ts sample
import { Autoinject, Injectable } from '@spinajs/di';
import { principalKey } from '@spinajs/authz';
import { SocketHub, principalRoom } from '@spinajs/http-socket';

// The registry of step 2.
declare class DeviceRegistry {
  revoke(deviceId: string): Promise<void>;
}

@Injectable()
export class DeviceAdmin {
  @Autoinject()
  protected Devices: DeviceRegistry;

  @Autoinject()
  protected Hub: SocketHub;

  public async revoke(deviceId: string): Promise<number> {
    await this.Devices.revoke(deviceId);

    const connections = await this.Hub.connectionsIn(principalRoom(principalKey({ type: 'device', id: deviceId })));
    for (const id of connections) {
      this.Hub.disconnect(id, 'unauthenticated');
    }
    return connections.length;
  }
}
```

4. Connect from the device. The `auth()` callback runs on every connect and reconnect; `auth_required` fires when the server refuses the credential, at the handshake or later.

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';

export function connectScanner(deviceToken: string, onLockedOut: (message: string) => void): SocketClient {
  const client = new SocketClient({ url: 'https://ops.example.com', clientId: 'scanner-12', auth: () => ({ deviceToken }) });
  client.on('auth_required', (error) => onLockedOut(error.message));
  return client;
}
```

## How it works

1. The handshake middleware refuses a cross-site `Origin` that is not same-origin or listed in `http.socket.cors.origins`, then checks the protocol and the `clientId`.
2. `SocketServer.identify()` asks every `SocketPrincipalSource` in ascending `order`. The first principal wins; a throw refuses the handshake (`AuthenticationFailed` answers `unauthenticated`).
3. No source answers: with `auth.required` the handshake is refused with `unauthenticated`; without it the connection runs as `UNATTENDED`, which every authz check denies.
4. `SocketPrincipalGuard` enforces `ceiling.expiresAt` on every sweep tick and every command, and asks the source's `revalidate()` every `revalidateMs`. `'invalid'` closes the connection; `'unavailable'` (or a throw) keeps it for one more window, then closes it if the answer stays the same.
5. A `'valid'` answer that carries the principal replaces it on the connection, so a renewed `validUntil` reaches the expiry check.

Details: [Principal sources and handshake security](../08-principal-sources.md) and [Principal revalidation](../09-revalidation.md).

## Variations

- **Bearer tokens of `@spinajs/authn`.** Without a source of your own, the client sends `auth: () => ({ token })` and `AuthnCredentialSource` resolves it through the registered `AuthnService`. It never reads cookies.
- **Session cookies.** `import '@spinajs/authn-http/socket'` before `SocketServer` resolves adds `SessionSocketPrincipalSource` (order 40). The same entry exports `Authenticated`, `NoImpersonationPolicy` and `MfaSatisfied`, socket-safe policies for `@SocketPolicy`.
- **Tell the client why.** Subclass `SocketPrincipalGuard` and override `close()` to push your own notice before `super.close()` ([Principal revalidation](../09-revalidation.md#socketprincipalguard-tell-the-client-why-before-closing)).
- **Slide a session only for active clients.** `revalidate()` gets `check.active`: extend the session only when it is `true`, so an idle tab does not keep a session alive.
- **Refuse by address.** A source with `order: 0` that throws `Forbidden` for blocked `handshake.address` values and otherwise returns `null` runs before every credential check ([Principal sources](../08-principal-sources.md#examples)).
- **Per-connection keys for every call.** A `SocketConnectionContext` adds keys such as the tenant to the store of every call of the connection ([Connection context](../18-connection-context.md)).

## Pitfalls

- Return `null` for "not my credential". A throw stops the other sources, so a source that throws for a missing token locks out every other kind of client.
- Answer `'invalid'` only for a definite refusal. A store outage mapped to `'invalid'` drops every connection at once and starts a reconnect storm.
- Source `name`s must be unique: revalidation finds a connection's source by `name`.
- A source registered after `SocketServer` resolved is never asked. Import it before.
- Never read a token from `handshake.query`: URLs end up in proxy and access logs. Send it in the handshake `auth` object.
- A source must not return a `system` or `unattended` principal: the handshake is refused with `internal`.

## See also

- [Principal sources and handshake security](../08-principal-sources.md)
- [Principal revalidation](../09-revalidation.md)
- [`@spinajs/http-socket-client` connection and reconnect](../../http-socket-client/01-connection-and-reconnect.md)
- [Authorize socket commands with permissions](03-authorize-commands-with-permissions.md)
- [authn recipes](../../authn/recipes/README.md)
