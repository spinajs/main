# Choose an implementation in config

Development should print text messages to the console, production should send them through a real SMS gateway. Register both implementations under one abstract class and let a config value name the one to inject. Switching providers, or adding one, becomes a config change.

## When to use

- One service has several backends: payment gateways, SMS providers, storage drivers.
- Each environment or deployment picks a different backend.
- A plugin registers a new backend, and config turns it on without changing the code that uses it.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- An abstract class as the contract; each implementation registered with `@Injectable(Contract)`.

## Steps

1. Define the contract and register every implementation under it. The config name of an implementation is its class name.
2. Name the implementation in config. Leave it unset to use the default:

```js title="config/sms.prod.js"
export default {
  sms: { provider: 'GatewaySms', gatewayUrl: 'https://sms-gateway.example.com/send' },
};
```

3. Inject it with `@AutoinjectNamedService(path, Contract, { default })`.
4. Resolve the consumer with `await`: the decorator makes its resolve asynchronous.

```ts sample
import { AsyncService, DI, Injectable } from '@spinajs/di';
import { AutoinjectNamedService, Config, Configuration } from '@spinajs/configuration';

export abstract class SmsSender {
  public abstract send(phone: string, text: string): Promise<void>;
}

@Injectable(SmsSender)
export class ConsoleSms extends SmsSender {
  public async send(phone: string, text: string) {
    console.log(`[sms to ${phone}] ${text}`);
  }
}

@Injectable(SmsSender)
export class GatewaySms extends SmsSender {
  @Config('sms.gatewayUrl')
  protected Url: string;

  public async send(phone: string, text: string) {
    await fetch(this.Url, { method: 'POST', body: JSON.stringify({ phone, text }) });
  }
}

@Injectable()
export class LoginCodes extends AsyncService {
  @AutoinjectNamedService('sms.provider', SmsSender, { default: ConsoleSms })
  protected Sms: SmsSender;

  public async sendCode(phone: string) {
    const code = String(Math.floor(100000 + Math.random() * 900000));
    await this.Sms.send(phone, `Your login code is ${code}`);
    return code;
  }
}

async function main() {
  await DI.resolve(Configuration);
  const codes = await DI.resolve(LoginCodes);
  await codes.sendCode('+48 600 000 000');
}

void main();
```

A typo fails with the list of what is registered: `sms.provider "GatewaySMS": no SmsSender is registered under that name (registered: "ConsoleSms", "GatewaySms")`.

## How it works

- When `LoginCodes` is built, the decorator reads `sms.provider` from the configuration of the nearest container that registers one, and resolves that configuration first if needed.
- An unset or empty value takes `default`: a name, a class, or a function that picks a name from the registered ones.
- `getRegisteredNames(SmsSender)` lists the names registered in the container lineage; `resolveNamed(SmsSender, name)` resolves the nearest registration with its own lifetime.
- The value is read once, when the consumer is built. Changing `sms.provider` later does not swap an instance that already exists.

See [Config-selected services](../08-config-selected-services.md) for every rule and error.

## Variations

- **An ordered list of implementations.** `@AutoinjectNamedServices` reads a list of `{ name, service }` entries and injects a `Map` in list order. Each instance must carry the same key property:

  ```ts
  // notifications.channels: [{ name: 'email', service: 'EmailChannel' }, { name: 'sms', service: 'SmsChannel' }]
  @AutoinjectNamedServices('notifications.channels', NotificationChannel, { lineage: true, keyBy: 'name' })
  protected Channels: Map<string, NotificationChannel>;
  ```

- **One class, several connections with their own options.** `@AutoinjectService(path, Contract)` passes each config entry to the constructor and injects a `Map` for a list, keyed by each instance's `ServiceName`. Mark such classes `@NewInstance()`; see [Services with options](../08-config-selected-services.md#services-with-options-custom-implementation).
- **A picker and a duck check.** `default` may be a function over the registered names, and `is` checks the instance when two copies of a package make `instanceof` fail:

  ```ts
  @AutoinjectNamedService('sms.provider', SmsSender, {
    default: (registered) => registered.find((name) => name !== 'ConsoleSms') ?? 'ConsoleSms',
    is: (instance) => typeof (instance as SmsSender).send === 'function',
  })
  protected Sms: SmsSender;
  ```

- **Optional.** `{ optional: true }` without a default injects `undefined` when the value is unset. A name that is not registered still throws.
- **From a function.** `await resolveNamedService(DI.RootContainer, 'sms.provider', SmsSender, { default: 'ConsoleSms' })` does the same without a decorator.
- **A stable name in bundled builds.** A minifier renames classes. Register a named factory, whose function name is the config name: `DI.register({ console: () => new ConsoleSms() }.console).as(SmsSender)`; see [Config name](../08-config-selected-services.md#config-name-register-under-another-name).

## Pitfalls

- **Forgetting `await`.** `DI.resolve(LoginCodes)` returns a promise because of the decorator, even when the class is not an `AsyncService`.
- **A typo found late.** An unknown name throws when the consumer is first resolved, not at boot. Resolve such services in a `Bootstrapper` or at startup to fail early.
- **Case.** Names match the class name exactly: `gatewaySms` is not `GatewaySms`.
- **Using it inside a source or a protocol.** These run while the configuration resolves; the decorator would wait on the configuration and never finish.
- **Singletons with `@AutoinjectService`.** A singleton is built once, so every entry gets the first entry's instance. Use `@NewInstance()`.

## See also

- [Config-selected services](../08-config-selected-services.md)
- [Use different values per environment](02-values-per-environment.md)
- [`@spinajs/di`](../../di/README.md)
