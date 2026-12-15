# Type commands, streams and events with a shared contract

`client.command<R>('name', payload)` trusts you to spell the name and shape the payload right. A contract is one TypeScript type that the server and the client both import. `client.typed(contract)` returns the same client with every command, stream item and event checked against it at compile time, at no runtime cost.

## When to use

- The server and the client live in one repository or share a package, and you want a renamed command or a changed payload to break the client build, not production.
- The app should call `tasks.get(id)`, not string command names spread over many files.

## What you need

- Packages: `@spinajs/http-socket-client`; `defineContract` comes from `@spinajs/http-socket-common` and is re-exported by both the client and `@spinajs/http-socket`.
- A module both sides can import, as `packages/http-socket-example/src/contract.ts` does.

## Steps

1. Declare the contract as a `type` (not an `interface`) with `commands`, `events` and optional `clientEvents`. A command maps to `[payload, result]`; a stream command declares `AsyncIterable<Item>` as its result.

```ts sample
import { defineContract } from '@spinajs/http-socket-client';

export interface Task {
  id: string;
  title: string;
  done: boolean;
}

export type TasksContract = {
  commands: {
    'tasks.get': [{ id: string }, Task];
    'tasks.save': [{ task: Task }, { savedAt: string }];
    'tasks.export': [{ fromIndex: number }, AsyncIterable<{ index: number; task: Task }>];
  };
  /** server to client */
  events: { 'tasks.changed': { id: string; by: string } };
  /** client to server */
  clientEvents: { 'tasks.viewing': { id: string } };
};

export const tasksContract = defineContract<TasksContract>();
```

2. Wrap the typed client in a small API class, so command names stay in one file. Every method below is checked against the contract: names, payloads, results, stream items and event payloads. The sample repeats the contract so it compiles on its own.

```ts sample
import { SocketClient, SocketException, defineContract, type TypedSocketClient } from '@spinajs/http-socket-client';

export interface Task {
  id: string;
  title: string;
  done: boolean;
}

export type TasksContract = {
  commands: {
    'tasks.get': [{ id: string }, Task];
    'tasks.save': [{ task: Task }, { savedAt: string }];
    'tasks.export': [{ fromIndex: number }, AsyncIterable<{ index: number; task: Task }>];
  };
  events: { 'tasks.changed': { id: string; by: string } };
  clientEvents: { 'tasks.viewing': { id: string } };
};

export const tasksContract = defineContract<TasksContract>();

export class TasksApi {
  private readonly socket: TypedSocketClient<TasksContract>;

  constructor(client: SocketClient) {
    this.socket = client.typed(tasksContract);
  }

  public get(id: string): Promise<Task> {
    return this.socket.command('tasks.get', { id }, { whenOffline: 'wait', timeoutMs: 5_000 });
  }

  /** Persisted and sent until answered; `opId` makes a repeated save run once. */
  public save(task: Task, opId: string): Promise<{ savedAt: string }> {
    return this.socket.durable('tasks.save', { task }, { key: opId });
  }

  /** Reads every task; after a drop it opens a new stream from the first row it has not seen. */
  public async exportAll(onTask: (task: Task) => void, maxAttempts = 5): Promise<number> {
    let next = 0;
    for (let attempt = 1; ; attempt++) {
      try {
        for await (const row of this.socket.stream('tasks.export', { fromIndex: next }, { credits: 32, whenOffline: 'wait' })) {
          onTask(row.task);
          next = row.index + 1;
        }
        return next;
      } catch (error) {
        if (!(error instanceof SocketException) || !error.retryable || attempt >= maxAttempts) throw error;
        // offline, the next stream waits for the reconnect by itself; online, back off first
        if (this.socket.state === 'online') await new Promise((resolve) => setTimeout(resolve, error.retryAfterMs ?? 200));
      }
    }
  }

  public onChanged(listener: (event: { id: string; by: string }) => void): () => void {
    return this.socket.on('tasks.changed', listener);
  }

  /** Fire-and-forget; false while offline. */
  public viewing(id: string): boolean {
    return this.socket.emit('tasks.viewing', { id });
  }
}

export function mistakesTheCompilerCatches(socket: TypedSocketClient<TasksContract>): void {
  // @ts-expect-error there is no command 'tasks.fetch'
  void socket.command('tasks.fetch', { id: '1' });
  // @ts-expect-error 'tasks.get' takes { id }
  void socket.command('tasks.get', { taskId: '1' });
  // @ts-expect-error 'tasks.changed' is a server event, not a client event
  socket.emit('tasks.changed', { id: '1', by: 'me' });
}
```

3. Use the class from the rest of the app. The typed view is the same object as the client, so connection state, listeners and `close()` are shared.

```ts sample
import { SocketClient, defineContract } from '@spinajs/http-socket-client';

type TasksContract = {
  commands: { 'tasks.get': [{ id: string }, { id: string; title: string; done: boolean }] };
  events: { 'tasks.changed': { id: string; by: string } };
};

const tasksContract = defineContract<TasksContract>();

export async function showTask(id: string, render: (title: string) => void): Promise<() => void> {
  const client = new SocketClient({ url: 'https://app.example.com', clientId: 'web-4f1c2a' });
  const tasks = client.typed(tasksContract);

  render((await tasks.command('tasks.get', { id }, { whenOffline: 'wait' })).title);
  const off = tasks.on('tasks.changed', async (event) => {
    if (event.id === id) render((await tasks.command('tasks.get', { id })).title);
  });

  return () => {
    off();
    void client.close();
  };
}
```

## How it works

- `defineContract<C>()` returns `{ kind: 'socket-contract' }`; the type `C` rides along on it.
- `client.typed(contract)` returns `this`, cast to `TypedSocketClient<C>`. Its `command`, `durable` and `stream` accept only `CommandName<C>` with the matching `CommandPayload<C, N>`; `on`, `once` and `off` accept `EventName<C>` or a lifecycle event (`state`, `auth_required` ...); `emit` accepts `ClientEventName<C>`.
- `stream()` yields `StreamItem<C, N>`: the `Item` of a result declared as `AsyncIterable<Item>`.
- Nothing is checked at runtime by the client. A server that answers another shape is not detected.

Every method and helper type: [Typed contracts](../07-typed-contracts.md) and [Contract helper types](../../http-socket-common/07-contract-helper-types.md).

## Variations

- **Let the server enforce the same contract.** Give the contract an id with `defineContract<TasksContract>('tasks')` and bind the controller with `@SocketController('tasks', { contract: tasksContract })`. With the application manifest and `system.manifest.mode` other than `off`, the server checks its handlers against the contract and validates each incoming payload ([Server-enforced contracts](../../http-socket/02-controllers.md#server-enforced-contracts)).
- **Several contracts on one client.** Call `typed()` once per feature contract; all views share one connection.
- **Defaults for every call.** A `SocketClient` subclass that overrides `command()` or `stream()` also applies to its typed views, since they are the same object ([Commands](../02-commands.md#socketclient-subclass-that-adds-call-defaults)).
- **Binary fields.** Type them as `ArrayBuffer | Uint8Array` on the result side: browsers receive an `ArrayBuffer`, Node a `Buffer`.

## Pitfalls

- An `interface` contract does not compile with `defineContract<C>()`: only a `type` alias gets the implicit index signature `Record<string, ...>` needs.
- `command()` on a stream command type-checks (its result type is `AsyncIterable<Item>`) but rejects at runtime with `failed_precondition`. Read stream commands with `stream()`.
- A server event named like a lifecycle event (`state`, `failed`, `acked` ...) never reaches `on()`. Pick other names in `events`.
- The contract types the client only. Without server enforcement, the server's handlers can drift from it unnoticed; share one module and let both sides compile against it.

## See also

- [Typed contracts](../07-typed-contracts.md)
- [Streams](../06-streams.md)
- [Typed contracts in `@spinajs/http-socket-common`](../../http-socket-common/06-typed-contracts.md)
- [Socket controllers](../../http-socket/02-controllers.md)
- [Queue writes that survive drops and reloads](02-queue-writes-that-survive-drops-and-reloads.md)
