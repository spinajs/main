# Push live updates to browsers

When a task on a project board changes, every browser that shows the board updates at once. The browser opens a WebSocket with the session cookie it already has, asks to watch one board through a command the server authorizes, and then receives events the server pushes from ordinary HTTP routes and jobs.

## When to use

- Several people look at the same data (a board, a document, an order queue) and must see each other's changes without reloading.
- A job finishes in the background and the user who started it should hear about it on every open tab.
- You want the same permissions on the socket as on the HTTP routes.

## What you need

- Packages: `@spinajs/http-socket` on the server, `@spinajs/http-socket-client` in the browser, `@spinajs/authn-http` (its `/socket` entry reads the session cookie), `@spinajs/authz-http`
- Sign-in and permissions from [Sign users in and protect routes](02-sign-in-and-protect-routes.md), with `project:read` and `task:update` in `authz.permissions`.

## Steps

1. Attach the socket server to the HTTP server and let the session cookie authenticate the handshake. Import `@spinajs/authn-http` before the socket server starts, so sockets and requests see the same client address.

```ts sample
import '@spinajs/authn-http';
import '@spinajs/authn-http/socket';
import '@spinajs/authz-http';
import { DI } from '@spinajs/di';
import { Controllers, HttpServer } from '@spinajs/http';
import { SocketServer } from '@spinajs/http-socket';

export async function startServers(): Promise<void> {
  await DI.resolve(Controllers);
  const http = await DI.resolve(HttpServer);
  await DI.resolve(SocketServer);
  await http.start();
}
```

2. Write the socket controller. A client joins a board's room only through a command that checks `project:read` on that board; a command or event without a policy is refused.

```ts sample
import { BaseSocketController, Command, Connection, Payload, SocketAccess, SocketConnection, SocketController, fromPayload } from '@spinajs/http-socket';

// the client sends the command 'board.watch'
@SocketController('board')
export class BoardSocket extends BaseSocketController {
  @Command('watch', { schema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', minLength: 1 } } } })
  @SocketAccess('project:read', { resource: fromPayload('projectId', 'project') })
  public async watch(@Payload() req: { projectId: string }, @Connection() conn: SocketConnection) {
    conn.join(`project:${req.projectId}`);
    return { watching: req.projectId };
  }

  @Command('unwatch', { schema: { type: 'object', required: ['projectId'], properties: { projectId: { type: 'string', minLength: 1 } } } })
  @SocketAccess('project:read', { resource: fromPayload('projectId', 'project') })
  public async unwatch(@Payload() req: { projectId: string }, @Connection() conn: SocketConnection) {
    conn.leave(`project:${req.projectId}`);
    return { watching: null };
  }
}
```

3. Push from the domain service, not from controllers, so HTTP routes, jobs and sockets all go through it:

```ts sample
import { Access, fromParam } from '@spinajs/authz-http';
import { Autoinject, Injectable } from '@spinajs/di';
import { BaseController, BasePath, Body, Ok, Param, Patch } from '@spinajs/http';
import { SocketHub } from '@spinajs/http-socket';
import { Schema } from '@spinajs/validation';

export interface Task {
  id: string;
  projectId: string;
  title: string;
  status: 'todo' | 'doing' | 'done';
}

@Injectable()
export class TaskBoard {
  @Autoinject()
  protected Hub: SocketHub;

  protected Tasks = new Map<string, Task>([['t-1', { id: 't-1', projectId: 'p-7', title: 'Write the release notes', status: 'todo' }]]);

  public async move(taskId: string, status: Task['status']): Promise<Task> {
    const task = { ...this.Tasks.get(taskId)!, status };
    this.Tasks.set(taskId, task);

    // every connection in the room, on every instance when an adapter is configured
    this.Hub.to(`project:${task.projectId}`).emit('tasks.changed', task);
    return task;
  }
}

@Schema({ type: 'object', properties: { status: { enum: ['todo', 'doing', 'done'] } }, required: ['status'], additionalProperties: false })
export class TaskMove {
  public status: Task['status'];

  constructor(data: Partial<TaskMove>) {
    Object.assign(this, data);
  }
}

@BasePath('tasks')
export class TasksController extends BaseController {
  @Autoinject()
  protected Board: TaskBoard;

  /** PATCH /tasks/t-1 { "status": "doing" }: every watcher of the board gets tasks.changed */
  @Patch(':id')
  @Access('task:update', { resource: fromParam('id', 'task') })
  public async move(@Param() id: string, @Body() move: TaskMove) {
    return new Ok(await this.Board.move(id, move.status));
  }
}
```

4. In the browser, connect, watch the board and apply each change. The cookie goes with the handshake because the page and the socket share an origin.

```ts sample
import { SocketClient, SocketException } from '@spinajs/http-socket-client';

interface Task {
  id: string;
  projectId: string;
  title: string;
  status: 'todo' | 'doing' | 'done';
}

export async function watchBoard(projectId: string, render: (task: Task) => void): Promise<() => Promise<void>> {
  const client = new SocketClient({ url: window.location.origin, clientId: `board-${crypto.randomUUID()}` });

  const stop = client.on('tasks.changed', (task: Task) => render(task));
  client.on('auth_required', () => window.location.assign('/login'));

  try {
    await client.command('board.watch', { projectId }, { whenOffline: 'wait', timeoutMs: 5_000 });
  } catch (error) {
    if (error instanceof SocketException && error.code === 'forbidden') {
      throw new Error(`no access to board ${projectId}`);
    }
    throw error;
  }

  return async () => {
    stop();
    await client.close();
  };
}
```

## How it works

```mermaid
sequenceDiagram
  participant B as Browser
  participant S as SocketServer
  participant P as SocketAccess policy
  participant H as TasksController
  participant T as TaskBoard
  B->>S: handshake + session cookie
  S->>S: SessionSocketPrincipalSource, principal user
  B->>S: command board.watch projectId p-7
  S->>P: check project:read on project p-7
  P-->>S: allowed, join room project:p-7
  S-->>B: reply watching p-7
  Note over H: another user PATCHes /tasks/t-1
  H->>T: move(t-1, doing)
  T->>S: hub.to(project:p-7).emit(tasks.changed)
  S-->>B: event tasks.changed
```

- The handshake runs the principal sources in order; `SessionSocketPrincipalSource` restores the session from the cookie as an HTTP request does, and revalidates it while the socket is open, so a logout closes the socket at the next check. See [Socket sessions](../authn-http/18-socket-sessions.md).
- Every command passes the pipeline of limits, policies and validation. `@SocketAccess` runs the same authz check as `@Access` on a route, with the resource read from the payload. A handler without `@SocketAccess` or `@SocketPolicy` is denied with reason `no_policy`. See [Policies and `@SocketAccess`](../http-socket/10-policies-and-access.md).
- Rooms are a server decision: the client asks, the handler joins. `SocketHub` pushes to rooms, connections or every device of a principal. See [Rooms and server push](../http-socket/07-rooms-and-push.md).
- The client reconnects with backoff. Within `http.socket.recovery.maxDisconnectionMs` (two minutes by default) the server restores the connection with its rooms and delivers the pushes it missed. See [Connection and reconnect](../http-socket-client/01-connection-and-reconnect.md) and [Shutdown and connection recovery](../http-socket/14-shutdown-and-recovery.md).

## Variations

- **Typed both ends.** Declare the commands and events once with `defineContract` and bind the controller to it; the client's `typed()` view and the server's validation then follow the contract. See [Typed contracts](../http-socket-common/06-typed-contracts.md).
- **Every device of one user.** Connections of an authenticated principal join `principal:<key>`; a `SocketHub` subclass can push "your export is ready" to all of them. See [Rooms and server push](../http-socket/07-rooms-and-push.md#sockethub-push-to-a-principal-on-every-device).
- **Commands that must not be lost.** `client.durable()` keeps commands in an outbox (IndexedDB in browsers) and the server runs each once; see [Durable commands](../http-socket-client/04-durable-commands.md).
- **Large results.** Return an async iterable and the client reads it with `stream()` under flow control; see [Stream replies](../http-socket/06-stream-replies.md).
- **More than one instance.** Configure a socket.io adapter so room pushes reach connections on every instance; see [Running several instances](../http-socket/17-several-instances.md).
- **Permission changes.** Connections of principals whose access changed get `authz.changed`; see [Access change push](../http-socket/11-access-change-push.md).

## Pitfalls

- **An unguarded handler is refused.** Under the default `http.socket.access.default: 'deny'`, a command without `@SocketAccess` or `@SocketPolicy` answers `forbidden`, and an event is dropped. Put a policy on every handler or on the class.
- **Do not let a client name its room.** A handler that joins whatever room the payload names lets anyone listen to any board. Check access to the resource, then build the room name on the server.
- **Push names.** A name must match `[\w.:-]`, at most 128 characters, and must not start with `sys.`. Give events a dotted prefix (`tasks.changed`) so they never collide with the client's lifecycle events (`state`, `refused`, ...).
- **Pages on another origin.** The handshake admits a same-origin page and the origins listed in `http.socket.cors.origins`, nothing else. List the origin of a separately hosted front end there; CORS settings of HTTP do not cover the WebSocket upgrade.

## See also

- [`@spinajs/http-socket`](../http-socket/README.md)
- [`@spinajs/http-socket-client`](../http-socket-client/README.md)
- [The example notes server and client](../http-socket-example/README.md)
- [Sign users in and protect routes](02-sign-in-and-protect-routes.md)
