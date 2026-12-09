# Test code that takes a lock

Code that calls `mutex_acquire()` needs a `Mutex` backend, and the database one needs a database. In a unit test, register a small in-memory `Mutex` instead, simulate another instance holding the lock, and check that your code skips the work and always releases. `DI.snapshot()` and `DI.restore()` put the real registration back after each test.

## When to use

- A unit test covers a job or service that locks with the `mutex_*` helpers or an injected `Mutex`.
- You want to test the "another instance holds the lock" branch without starting two processes.
- A CLI tool or single-process worker needs locks but no database.

## What you need

- Packages: `@spinajs/threading`, `@spinajs/di`, `luxon` (for the `MutexLock` dates)
- Any test runner. The sample calls `node:assert` directly; put the snapshot and restore lines in `beforeEach` and `afterEach`.

## Steps

1. Extend `Mutex` and implement its seven methods over a `Map`. Default a missing `Holder` the way `OrmMutex` does: `processIdentity()`, one holder per process.
2. Before the test, take `DI.snapshot()` and register the fake with `DI.register(InMemoryMutex).as(Mutex)`. The helpers resolve `Mutex` on every call, so the code under test picks the fake up.
3. Take the lock with another `Holder` to play a second instance.
4. Run the code under test and assert on its result and on the lock state.
5. `await DI.restore(snapshot)` after the test.

```ts sample
import assert from 'node:assert';
import { DI } from '@spinajs/di';
import { DateTime } from 'luxon';
import {
  LockResult,
  Mutex,
  MutexLock,
  MutexLockOptions,
  mutex_acquire,
  mutex_get,
  mutex_release,
  processIdentity,
} from '@spinajs/threading';

// Code under test.
export async function importPrices(load: () => Promise<number>): Promise<number | 'skipped'> {
  const options = { Name: 'price-import', ttl: 60_000 };
  if (!(await mutex_acquire(options)).Locked) {
    return 'skipped';
  }

  try {
    return await load();
  } finally {
    await mutex_release(options);
  }
}

export class InMemoryMutex extends Mutex {
  protected locks = new Map<string, MutexLock>();

  protected holderOf(options: MutexLockOptions): string {
    return options.Holder?.trim() || processIdentity();
  }

  public async acquire(options: MutexLockOptions): Promise<LockResult> {
    const lock = await this.createRow(options);
    const holder = this.holderOf(options);

    if (lock.Locked && lock.Holder !== holder) {
      return { Locked: false, Mutex: { ...lock } };
    }

    Object.assign(lock, { Locked: true, Holder: holder, Updated_at: DateTime.now() });
    return { Locked: true, Mutex: { ...lock } };
  }

  public async renew(options: MutexLockOptions): Promise<boolean> {
    const lock = this.locks.get(options.Name);
    return !!lock && lock.Locked && lock.Holder === this.holderOf(options);
  }

  public async release(options: MutexLockOptions, deleteOnClose?: boolean): Promise<boolean> {
    const lock = this.locks.get(options.Name);
    if (!lock || lock.Holder !== this.holderOf(options)) {
      return false;
    }

    if (deleteOnClose) {
      this.locks.delete(options.Name);
    } else {
      Object.assign(lock, { Locked: false, Updated_at: DateTime.now() });
    }
    return true;
  }

  public async create(options: MutexLockOptions): Promise<MutexLock> {
    return { ...(await this.createRow(options)) };
  }

  public async delete(options: MutexLockOptions): Promise<boolean> {
    const lock = this.locks.get(options.Name);
    return !!lock && !lock.Locked && this.locks.delete(options.Name);
  }

  public async get(name: string): Promise<MutexLock | null> {
    const lock = this.locks.get(name);
    return lock ? { ...lock } : null;
  }

  public async wait(name: string): Promise<boolean> {
    return !this.locks.get(name)?.Locked;
  }

  protected async createRow(options: MutexLockOptions): Promise<MutexLock> {
    let lock = this.locks.get(options.Name);
    if (!lock) {
      const now = DateTime.now();
      lock = { Name: options.Name, Holder: this.holderOf(options), Locked: false, Created_at: now, Updated_at: now };
      this.locks.set(options.Name, lock);
    }
    return lock;
  }
}

async function testSkipsWhileAnotherInstanceImports() {
  const snapshot = DI.snapshot();
  try {
    DI.register(InMemoryMutex).as(Mutex);
    await mutex_acquire({ Name: 'price-import', Holder: 'other-instance' });

    let loaded = false;
    const result = await importPrices(async () => {
      loaded = true;
      return 10;
    });

    assert.strictEqual(result, 'skipped');
    assert.strictEqual(loaded, false);
  } finally {
    await DI.restore(snapshot);
  }
}

async function testReleasesWhenTheImportFails() {
  const snapshot = DI.snapshot();
  try {
    DI.register(InMemoryMutex).as(Mutex);

    await assert.rejects(
      importPrices(() => Promise.reject(new Error('price feed down'))),
      /price feed down/,
    );
    assert.strictEqual((await mutex_get('price-import'))?.Locked, false);
  } finally {
    await DI.restore(snapshot);
  }
}

async function main() {
  await testSkipsWhileAnotherInstanceImports();
  await testReleasesWhenTheImportFails();
  console.log('ok');
  // ok
}

void main();
```

## How it works

1. Every `mutex_*` helper calls `DI.resolve(Mutex)` on the root container, and DI returns the singleton of the last class registered as `Mutex`. Registering the fake in the test replaces the backend for every following call.
2. The fake keeps one `MutexLock` per name. Like `OrmMutex`, it grants the lock to a free row or to the holder that already has it, and releases only for the same holder.
3. `DI.snapshot()` copies the container's registrations and cache; `DI.restore()` puts them back, so the next test, or the app, gets its own backend again.

See [Mutex backends](../02-mutex-backends.md#the-mutex-contract) for what each method must return, and [Child containers](../../di/05-child-containers.md#container-api) for `snapshot()` and `restore()`.

## Variations

- **A service that injects the backend.** For `@Autoinject(Mutex)` in a class, register the fake before the class is resolved: an instance already built keeps the backend it got.
- **Simulate a lost lock.** Extend the fake and return `false` from `renew()` to test the heartbeat branch of [Run a job on one instance only](01-run-a-job-on-one-instance.md).
- **Keep it in production.** For a single-process tool, use a backend with a lease and a real `wait()`, such as `LeaseMutex` in [Mutex backends](../02-mutex-backends.md#mutex-a-lease-backend-in-memory), registered with `@Injectable(Mutex)`.
- **A backend that always says no.** `AlwaysBusyMutex` in [Replace the backend in tests](../02-mutex-backends.md#replace-the-backend-in-tests) is the shortest fake for the "skipped" branch.

## Pitfalls

- **This fake has no expiry and its `wait()` does not wait.** It answers at once whether the lock is free. Test lease behaviour against `OrmMutex` and a real database.
- **Same holder in both roles.** Without a distinct `Holder`, the "other instance" and the code under test share `processIdentity()`, and both get `Locked: true`.
- **Forgetting `restore()`.** The fake stays registered for later tests in the same process. Restore in `finally` or `afterEach`.
- **Implement all seven methods.** `Mutex` is abstract; a missing method fails to compile, and a fake that returns wrong shapes makes the code under test take the wrong branch.

## See also

- [Mutex backends](../02-mutex-backends.md)
- [Named mutex](../01-named-mutex.md)
- [Child containers](../../di/05-child-containers.md)
- [Run a job on one instance only](01-run-a-job-on-one-instance.md)
