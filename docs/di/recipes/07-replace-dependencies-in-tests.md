# Replace dependencies in tests

A test needs the real class under test and fakes for what it talks to: a payment gateway, a clock, an HTTP client. Build the subject in a child container that holds the fakes, or snapshot the root container and restore it after the test. The app's registrations stay untouched either way.

## When to use

- A unit test must not reach the network, the database or the real clock.
- A test registers overrides and must not leak them into the next test.
- Tests share one process (mocha, node:test) and import modules that register with `@Injectable`.

## What you need

- Packages: `@spinajs/di`
- Any test runner. The samples call `node:assert` directly; put the setup and teardown lines in your runner's `beforeEach` and `afterEach`.

## Steps

1. Create a scope per test with `DI.child({ isolateSingletons: true })`. With `isolateSingletons`, a service the app registered in the root is built in the scope, so it gets the scope's fakes.
2. Register each fake under the contract the subject injects: a fake class, or a factory for a one-off object.
3. Resolve the subject from the scope and assert on it.
4. Dispose the scope after the test. Root instances are not touched.

```ts sample
import assert from 'node:assert';
import { Autoinject, DI, Injectable } from '@spinajs/di';

abstract class PaymentGateway {
  public abstract charge(cents: number): Promise<string>;
}

@Injectable(PaymentGateway)
class StripeGateway extends PaymentGateway {
  public async charge(): Promise<string> {
    throw new Error('no network in tests');
  }
}

@Injectable()
class CheckoutService {
  @Autoinject()
  protected Gateway: PaymentGateway;

  public async pay(cents: number) {
    if (cents <= 0) {
      throw new Error('amount must be positive');
    }
    return this.Gateway.charge(cents);
  }
}

class FakeGateway extends PaymentGateway {
  public readonly Charged: number[] = [];

  public async charge(cents: number) {
    this.Charged.push(cents);
    return `fake-${this.Charged.length}`;
  }
}

async function testCheckoutCharges() {
  const scope = DI.child({ isolateSingletons: true });
  scope.register(FakeGateway).as(PaymentGateway);

  const checkout = scope.resolve(CheckoutService);
  assert.strictEqual(await checkout.pay(1999), 'fake-1');
  assert.deepStrictEqual(scope.resolve(FakeGateway).Charged, [1999]);

  await scope.dispose();
}

async function main() {
  await testCheckoutCharges();
  console.log('ok', DI.resolve(PaymentGateway) instanceof StripeGateway);
  // ok true
}

void main();
```

When the code under test reads the root container itself (`DI.resolve()` in a function, an `@Injectable` registered at import), override the root and put it back afterwards:

5. Take `DI.snapshot()` before the test, after every module is imported.
6. Register the fakes in the root and run the test.
7. `await DI.restore(snapshot)` after the test. It disposes what the test built and puts registrations, values, cache and listeners back.

```ts sample
import assert from 'node:assert';
import { DI, Injectable } from '@spinajs/di';

abstract class Clock {
  public abstract now(): Date;
}

@Injectable(Clock)
class SystemClock extends Clock {
  public now() {
    return new Date();
  }
}

class FrozenClock extends Clock {
  public now() {
    return new Date('2026-01-01T00:00:00Z');
  }
}

function isTrialExpired(startedAt: Date) {
  const days = (DI.resolve(Clock).now().getTime() - startedAt.getTime()) / 86_400_000;
  return days > 14;
}

async function testTrialExpiry() {
  const snapshot = DI.snapshot();
  try {
    DI.register(FrozenClock).as(Clock);
    assert.strictEqual(isTrialExpired(new Date('2025-12-10T00:00:00Z')), true);
    assert.strictEqual(isTrialExpired(new Date('2025-12-25T00:00:00Z')), false);
  } finally {
    await DI.restore(snapshot);
  }
}

async function main() {
  await testTrialExpiry();
  console.log('ok', DI.resolve(Clock) instanceof SystemClock);
  // ok true
}

void main();
```

In mocha the snapshot pair is two hooks:

```ts
let snapshot: ContainerSnapshot;

beforeEach(() => {
  snapshot = DI.snapshot();
});

afterEach(async () => {
  await DI.restore(snapshot);
});
```

## How it works

- A child container sees every root registration and can override any key for itself. With `isolateSingletons: true` it also owns every singleton resolved through it, so `CheckoutService` is built in the scope with the scope's `FakeGateway`, while the root keeps its own. See [Child containers](../05-child-containers.md#which-container-owns-an-instance).
- `snapshot()` copies the container's registrations, values, cache and listeners. `restore()` waits for resolves in flight, disposes the children and services created since the snapshot, then puts the copy back in one step. See [Snapshot and restore](../05-child-containers.md#snapshot-and-restore).

## Variations

- **Check the wiring.** `scope.describe()` lists what the scope itself registered, with each implementation's lifetime, injections and whether it is built ([Inspecting a container](../17-inspecting-a-container.md)):

  ```ts
  const gateway = scope.describe().services.find((s) => s.token === 'PaymentGateway');
  assert.strictEqual(gateway?.implementations[0].name, 'FakeGateway');
  ```

- **A one-off fake.** Register a factory: `scope.register(() => ({ charge: async () => 'ok' })).as(PaymentGateway)`. Factory results are not cached, so each resolve gets a new object.
- **Rebuild one service.** `DI.uncache(SystemClock)` drops the cached instance, so the next resolve builds it again. Pass the class that was built: `DI.uncache(Clock)` leaves the `SystemClock` instance in place.
- **Fail on a missing registration.** `DI.resolve(Contract, true)` throws `Type <Name> is not registered at container` instead of building the abstract class.

## Pitfalls

- **A plain `DI.child()` ignores fakes for root-registered singletons.** `CheckoutService` is registered in the root, so the root owns it and builds it with the real gateway. Use `isolateSingletons: true`.
- **Import every module before `snapshot()`.** `restore()` takes back what a decorator registered after the snapshot, and importing the module again does not run the decorator again.
- **`get()` and `has()` look in ancestors**, also in an isolated scope: they can return the root's instance while `resolve()` builds the scope's own.
- **Overriding after the subject is built** has no effect on that instance. Register fakes first, resolve second.

## See also

- [Child containers](../05-child-containers.md)
- [Replace a service with your own implementation](01-replace-a-service.md)
- [Scope services per tenant with child containers](05-scope-per-tenant.md)
- [Registering services](../01-registering-services.md#checking-and-removing-registrations)
