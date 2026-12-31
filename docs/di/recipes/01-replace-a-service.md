# Replace a service with your own implementation

A package registers a default implementation under a contract, and your code needs different behaviour. Register your class under the same contract: every consumer gets it, and none of them changes.

## When to use

- A framework default almost fits and you want to extend it: add a header, a prefix, a pepper.
- You replace a whole service: another mail transport, a hasher, a storage backend.
- A deployment (staging, a customer install) needs one service to behave differently.

## What you need

- Packages: `@spinajs/di`
- `experimentalDecorators` and `emitDecoratorMetadata` in `tsconfig.json`; see [Install](../README.md#install).
- The contract the service is registered under: usually an abstract class the package exports.

## Steps

1. Find the contract. Consumers inject an abstract class (`PasswordHasher` below), and the package registers its default with `@Injectable(PasswordHasher)`.
2. Write your class. Subclass the default to keep its logic and change one part, or subclass the contract to replace it.
3. Register your class under the contract with `DI.register(...).as(Contract)`, after the package's module is imported and before anything resolves the contract. The last registration wins.
4. Optionally, check at startup that your class is the one registered.

```ts sample
import { createHash } from 'node:crypto';
import { Autoinject, DI, Injectable } from '@spinajs/di';

// Shipped by a package: the contract and its default.
abstract class PasswordHasher {
  public abstract hash(password: string): string;
}

@Injectable(PasswordHasher)
class Sha256Hasher extends PasswordHasher {
  public hash(password: string) {
    return createHash('sha256').update(password).digest('hex');
  }
}

// Your app: keep the default algorithm, add a pepper.
class PepperedHasher extends Sha256Hasher {
  public hash(password: string) {
    return super.hash(`${password}:${process.env.PASSWORD_PEPPER ?? 'dev-pepper'}`);
  }
}

class SignupService {
  @Autoinject()
  protected Hasher: PasswordHasher;

  public register(email: string, password: string) {
    return { email, hash: this.Hasher.hash(password).slice(0, 12) };
  }
}

DI.register(PepperedHasher).as(PasswordHasher);

if (!DI.checkType(PasswordHasher, PepperedHasher)) {
  throw new Error('PepperedHasher must be registered as PasswordHasher');
}

console.log(DI.resolve(SignupService).register('ann@example.com', 'secret'));
console.log(DI.getRegisteredTypes(PasswordHasher).map((t) => t.name));
// [ 'Sha256Hasher', 'PepperedHasher' ]
```

## How it works

- A key holds a list of registrations. `@Injectable(PasswordHasher)` adds `Sha256Hasher` when its module is imported; your `DI.register()` call appends `PepperedHasher`.
- A single resolve takes the **last** registration, so `@Autoinject() Hasher: PasswordHasher` gets a `PepperedHasher`. The default stays registered and is still part of list resolves.
- Nothing is built at registration time. The first resolve builds the instance and, for a singleton, caches it.

See [Registering services](../01-registering-services.md#replacing-a-registered-service) for the full rules.

## Variations

- **The contract is an interface.** An interface does not exist at runtime, so it cannot be a key. Make a typed token and register under it; `DI.resolve()` then returns the interface type.

  ```ts sample
  import { DI, token } from '@spinajs/di';

  interface SmsGateway {
    send(phone: string, text: string): Promise<string>;
  }

  const SMS_GATEWAY = token<SmsGateway>('app.sms-gateway', 'sends text messages');

  class LogOnlyGateway implements SmsGateway {
    public async send(phone: string, text: string) {
      return `would send "${text}" to ${phone}`;
    }
  }

  DI.register(LogOnlyGateway).asToken(SMS_GATEWAY);

  async function main() {
    const gateway = DI.resolve(SMS_GATEWAY); // typed SmsGateway
    console.log(await gateway.send('+48 600 000 000', 'Your code is 4821'));
  }

  void main();
  ```

  The token is the plain string key plus a type, so `DI.resolve('app.sms-gateway')` finds the same registration. See [Typed tokens](../16-typed-tokens.md).

- **Replace only in one environment.** Wrap the registration in a condition (`if (process.env.APP_ENV === 'staging')`), as in [Swap the mail transport in a staging build](../01-registering-services.md#swap-the-mail-transport-in-a-staging-build).
- **Re-register a class to make it win again.** `DI.register(Sha256Hasher).as(PasswordHasher, { replace: true })` moves an already registered class to the end of the list.
- **Remove the default.** `DI.unregister(Sha256Hasher)` removes it from every list. A list resolved before keeps its instance: call `DI.uncache(PasswordHasher)` when something may already have resolved `Array.ofType(PasswordHasher)`.

## Pitfalls

- **Registering after the first resolve.** A singleton already built stays in the cache and in every object it was injected into. Register at the top of your entry file, before bootstrap.
- **Two classes with the same name.** Keys are class names, so registering two different classes named `PasswordHasher` under one key throws `BindException`. Give every injectable class a unique name.
- **Registering under the concrete class.** `DI.register(PepperedHasher).as(Sha256Hasher)` puts your class in the place of `Sha256Hasher` only: code that injects the contract gets it as long as `Sha256Hasher` is the last registration there, and loses it when another package registers its own class under `PasswordHasher`. Register under the contract to replace the service. Use the concrete class to replace one member of a list, see [Change or replace a shipped engine](../../templates/recipes/04-change-a-shipped-engine.md).

## See also

- [Registering services](../01-registering-services.md)
- [Typed tokens](../16-typed-tokens.md)
- [Build a plugin point with many implementations](02-plugin-point.md)
- [Replace dependencies in tests](07-replace-dependencies-in-tests.md)
