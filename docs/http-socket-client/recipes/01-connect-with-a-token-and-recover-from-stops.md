# Connect with a token and recover from stops

A real-time app must stay connected while access tokens expire, the network drops and the server restarts. `SocketClient` reconnects with backoff by itself and asks your `auth()` callback for a token on every attempt. This recipe wires the parts it leaves to you: a stable client id, a fresh token, a connection banner, and a way back after a stop.

## When to use

- A browser or Node app talks to a `@spinajs/http-socket` server that needs a bearer token.
- Tokens expire while the socket stays open, and the user must sign in again without a page reload.
- The UI should show "offline, retrying" instead of failing silently.

## What you need

- Packages: `@spinajs/http-socket-client` (browser or Node; the main entry imports no Node built-in).
- A server with a principal source that reads `token` from the handshake: see [Principal sources and handshake security](../../http-socket/08-principal-sources.md).
- A token source of your app that refreshes the access token, and a sign-in screen.

## Steps

1. Create the client. Keep one `clientId` per install, and return a fresh token from `auth()` on every call: the client calls it again on each reconnect.

```ts sample
import { SocketClient, type AuthPayload } from '@spinajs/http-socket-client';

export interface Session {
  /** A valid access token; refreshes it when it is about to expire and rejects when the refresh token is gone. */
  accessToken(): Promise<string>;
  /** Shows the sign-in screen and resolves once the user signed in again. */
  signIn(): Promise<void>;
}

function storedClientId(): string {
  const existing = localStorage.getItem('app.clientId');
  if (existing) return existing;
  const created = `web-${crypto.randomUUID()}`;
  localStorage.setItem('app.clientId', created);
  return created;
}

export function createClient(session: Session): SocketClient {
  return new SocketClient({
    url: 'https://app.example.com',
    clientId: storedClientId(),
    auth: async (): Promise<AuthPayload> => ({ token: await session.accessToken() }),
    reconnect: { minMs: 500, maxMs: 15_000 },
    // listeners first, then connect()
    autoConnect: false,
  });
}
```

2. Show the connection state, and handle the three stops. After a stop the client stays `offline` until you call `connect()`.

```ts sample
import { SocketClient, type ConnectionState } from '@spinajs/http-socket-client';

interface Session {
  signIn(): Promise<void>;
}

const LABELS: Record<ConnectionState, string> = {
  connecting: 'Connecting...',
  online: '',
  offline: 'Offline. Retrying...',
  closed: 'Signed out',
};

export function watchConnection(client: SocketClient, session: Session, banner: HTMLElement): () => void {
  const subscriptions = [
    client.on('state', (state) => {
      banner.textContent = LABELS[state];
    }),
    // the server refused the token or revoked it, or auth() rejected
    client.on('auth_required', async () => {
      banner.textContent = 'Your session has ended. Sign in to continue.';
      await session.signIn();
      client.connect();
    }),
    // the server speaks another protocol version: only a newer app build helps
    client.on('incompatible', () => {
      banner.textContent = 'A new version is available. Reload the page.';
    }),
    // forbidden (for example a foreign origin) or invalid_argument: retrying cannot fix it
    client.on('refused', (error) => {
      banner.textContent = `Connection refused: ${error.message}`;
    }),
  ];

  client.connect();
  return () => subscriptions.forEach((unsubscribe) => unsubscribe());
}
```

3. Let user requests ride out a short reconnect. With `whenOffline: 'wait'`, a command called while offline is held and sent once the client is online; `timeoutMs` covers the wait and the reply.

```ts sample
import { SocketClient, SocketException } from '@spinajs/http-socket-client';

interface InboxItem {
  id: string;
  subject: string;
}

export async function loadInbox(client: SocketClient): Promise<InboxItem[] | undefined> {
  try {
    return await client.command<InboxItem[]>('inbox.list', { limit: 50 }, { whenOffline: 'wait', timeoutMs: 10_000 });
  } catch (error) {
    // still offline after 10 s, or the connection dropped before the reply: let the user retry
    if (error instanceof SocketException && error.retryable) return undefined;
    throw error;
  }
}
```

4. On sign-out, close the client. `close()` is final: it rejects pending commands and releases the socket. Create a new client for the next user.

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';

export async function signOut(client: SocketClient, clearTokens: () => void): Promise<void> {
  await client.close();
  clearTokens();
}
```

## How it works

1. `connect()` moves the state to `connecting`. socket.io asks for the handshake, and the client sends `{ ...await auth(), protocol, clientId }`. Your fields cannot override `protocol` or `clientId`.
2. The server accepts: the state becomes `online`, the backoff resets, and held commands go out in call order.
3. A drop or a retryable refusal (`internal`, `unavailable`, a timeout after `connectTimeoutMs`) sets `offline` and schedules the next attempt after `min(maxMs, minMs * 2^attempt)`, shortened by `jitter`. A `retryAfterMs` from the server (also from its `sys.shutdown` notice) is a floor, capped at 5 minutes.
4. A refusal no retry can fix stops the client and fires one event:

| Refusal | Event | What to do |
| --- | --- | --- |
| `unauthenticated` at the handshake, a credential the server revoked while connected, or an `auth()` that throws | `auth_required` | Sign in again, then `connect()`. |
| `version_mismatch` | `incompatible` | Ask for a reload. |
| any other code with `retryable: false` except `internal` | `refused` | Show the reason. |

Every state, option and backoff rule: [Connection and reconnect](../01-connection-and-reconnect.md). The handshake fields: [Handshake](../../http-socket-common/02-handshake.md).

## Variations

- **Extra handshake fields.** `auth()` may return more than a token, for example `{ token, tenant: 'acme', build: '2026.12.1' }`. The server reads them in a principal source ([Principal sources](../../http-socket/08-principal-sources.md)).
- **Go quiet in a hidden tab.** `disconnect()` goes `offline` and stops reconnecting until `connect()`:

```ts sample
import { SocketClient } from '@spinajs/http-socket-client';

export function pauseWhenHidden(client: SocketClient): void {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') client.disconnect();
    else client.connect();
  });
}
```

- **WebSocket only, behind a proxy.** `path` sets the socket.io endpoint; `io` passes transport settings to `socket.io-client`: `new SocketClient({ url, path: '/ws/socket.io', io: { transports: ['websocket'] } })`. In Node, `io.extraHeaders` adds headers to the handshake request.
- **Warn before a server restart.** The server's notice is an ordinary event: `client.on<{ retryAfterMs?: number }>('sys.shutdown', ({ retryAfterMs }) => ...)` ([Events](../03-events.md#system-events)).
- **Retry a read yourself.** `ReconnectPolicy` is the client's backoff, exported for app-level retries ([Errors and retries](../08-errors-and-retries.md#reconnectpolicy-reuse-for-your-own-retries)).

## Pitfalls

- A token captured once (`const token = await getToken(); auth: () => ({ token })`) goes stale: every reconnect after it expires ends in `auth_required`. Read the token inside `auth()`.
- Without listeners for `incompatible` and `refused`, a stopped client stays `offline` and nothing tells the user.
- socket.io's own reconnection settings (`io: { reconnection: true, reconnectionDelayMax }`) do nothing: the client forces `reconnection: false` and uses `reconnect` instead.
- `connect()` after `close()` throws `Error('the client is closed')`. Use `disconnect()` for a pause and `close()` only for the end.
- A plain command that failed with a retryable `unavailable` after it was sent may have run on the server. Retry reads freely; send writes that must not be lost or doubled as [durable commands](02-queue-writes-that-survive-drops-and-reloads.md).
- `emit()` while offline drops the event and returns `false`; it is never queued.

## See also

- [Connection and reconnect](../01-connection-and-reconnect.md)
- [Commands](../02-commands.md)
- [Events](../03-events.md)
- [Queue writes that survive drops and reloads](02-queue-writes-that-survive-drops-and-reloads.md)
- [`@spinajs/http-socket`](../../http-socket/README.md)
