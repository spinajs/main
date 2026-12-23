# Shut down without losing work

On `SIGTERM` a container platform gives your process a few seconds before it kills it. Stop accepting requests, let background work finish within a time limit, then close the database, in that order, and report any step that fails without skipping the rest.

## When to use

- A service runs in Docker, Kubernetes or under a process manager that sends `SIGTERM` on deploy.
- Request handlers start work that finishes after the response (audit entries, e-mails, cache warm-up) and must not be cut off.
- Teardown has an order: the HTTP server before the queue, the queue before the database.

## What you need

- Packages: `@spinajs/util`

## Steps

1. Register a shutdown handler per resource with `onShutdown(handler, { name })`, in the order you open the resources. They run in reverse order: the last opened closes first.
2. Run work that follows a response through a `TaskTracker`: `defer(work)` starts it on a later turn of the event loop and reports its errors to your reporter.
3. In a shutdown handler, wait for `tracker.drain()` with `settleWithin(promise, ms)`, so a hung task cannot hold the shutdown forever.
4. To trigger the shutdown yourself (a health check, a test), call `runShutdown(reporter)`.

```ts sample
import { createServer } from 'node:http';
import { TaskTracker, onShutdown, runShutdown, settleWithin, sleep } from '@spinajs/util';

const db = {
  async close() {
    await sleep(20);
    console.log('database closed');
  },
};

const background = new TaskTracker((err) => console.error('background task failed', err));

const server = createServer((req, res) => {
  res.end('accepted');
  background.defer(async () => {
    await sleep(100);
    console.log(`audit entry written for ${req.url}`);
  });
});

onShutdown(() => db.close(), { name: 'database' });

onShutdown(
  async () => {
    const outcome = await settleWithin(background.drain(), 5_000);
    if (outcome.status === 'timeout') console.warn(`${background.size} background tasks did not finish`);
  },
  { name: 'background-tasks' },
);

onShutdown(
  () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  { name: 'http-server' },
);

server.listen(0, async () => {
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  console.log(await (await fetch(`http://127.0.0.1:${port}/orders`)).text());

  // SIGINT and SIGTERM run the same handlers, then exit with code 0.
  await runShutdown((err, name) => console.error(`shutdown step ${name} failed`, err));
  // accepted
  // audit entry written for /orders
  // database closed
});
```

## How it works

```mermaid
sequenceDiagram
  participant OS as Platform
  participant Util as runShutdown
  participant Http as http-server
  participant Bg as background-tasks
  participant Db as database
  OS->>Util: SIGTERM
  Util->>Http: close, stop accepting connections
  Util->>Bg: drain, at most 5 s
  Util->>Db: close
  Util->>OS: process.exit(0)
```

- The first `onShutdown` call attaches `process.once` listeners for `SIGINT` and `SIGTERM`; importing the package attaches nothing. On a signal, the listener runs `runShutdown()`, then `process.exit(0)`.
- `runShutdown` awaits the handlers one at a time, last registered first. A handler that throws or rejects goes to the reporter (default `console.error`) with its name, and the next handler still runs.
- `runShutdown` runs once: every later call, and the signal listener, get the same promise.
- `TaskTracker.drain()` waits for every task deferred so far, including tasks deferred while it drains. `settleWithin` never rejects: it answers `{ status: 'fulfilled' }`, `{ status: 'rejected' }` or `{ status: 'timeout' }`, and leaves the work running.
- `onShutdown` returns a function that removes the handler, for a resource closed before the process ends.

See [Process helpers](../06-process-helpers.md#graceful-shutdown) and [Async helpers](../14-async-helpers-caches-and-graphs.md#async-helpers) for details.

## Variations

- **One budget for the whole shutdown.** A `Deadline` shares one time limit among several steps: `deadline.race(step)` answers the step's result or `Deadline.EXPIRED`.

  ```ts sample
  import { Deadline, sleep } from '@spinajs/util';

  async function stopAll(steps: Record<string, () => Promise<void>>): Promise<string[]> {
    const deadline = new Deadline(10_000);
    const skipped: string[] = [];
    try {
      for (const [name, step] of Object.entries(steps)) {
        if ((await deadline.race(step())) === Deadline.EXPIRED) skipped.push(name);
      }
    } finally {
      deadline.clear();
    }
    return skipped;
  }

  stopAll({ queue: () => sleep(50), cache: () => sleep(10) }).then((skipped) => console.log('skipped', skipped));
  // skipped []
  ```

- **Dispose the DI container.** Register `onShutdown(() => DI.dispose(), { name: 'di' })` first, so it runs last, after the services that use it stopped; see [Process helpers](../06-process-helpers.md#shutdown-handler-tear-down-the-di-container-and-flush-a-queue).
- **Your host has its own stop hook.** Call `runShutdown(reporter)` from it. The signal listeners stay attached: a `SIGINT` or `SIGTERM` runs the same handlers and exits. A host that must handle these signals itself keeps its own list of teardown functions instead of `onShutdown`.

## Pitfalls

- **A handler without a name** is reported as its function name, or `anonymous` for an inline arrow function. Always pass `{ name }`.
- **A second `SIGINT` is not caught.** The listeners use `process.once`, so pressing Ctrl+C twice ends the process at once.
- **Handlers added after the shutdown started** are not run.
- **`settleWithin`, `Deadline` and `withTimeout` do not cancel anything.** They stop waiting. Pass an `AbortSignal` to work that must stop.
- **Shutdown handlers in tests** leak between tests and keep signal listeners attached. Call `clearShutdownHandlers()` in `afterEach`.

## See also

- [Process helpers](../06-process-helpers.md)
- [Async helpers, caches and graphs](../14-async-helpers-caches-and-graphs.md)
- [Process many items without overloading a dependency](03-bounded-concurrency.md)
