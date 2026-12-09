# Give each test its own configuration

A test should not depend on the files in the working directory, on `APP_ENV` or on what another test set. Build a small `FrameworkConfiguration` subclass that skips the files and returns values from code, register it in a child container per test, and dispose the child afterwards. Schemas and protocols still run, so the test sees the same defaults and errors as the app.

## When to use

- Unit and integration tests of services that read config.
- Several scenarios in one test file need different values.
- A worker process gets its configuration from the parent and must not read local files.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- Services that read config through `@Config` or the config-selected decorators, resolved in the test's container.

## Steps

1. Write a factory that returns a configuration class for a set of values. Override `loadSources()` to skip the files and `onLoad()` to return the values. Set `Env` so the command line and `APP_ENV` of the machine do not leak in.
2. For each test, create a child container, register the configuration class and the services under test in it, and resolve the configuration.
3. Dispose the child when the test ends.

```ts sample
import { DI, IContainer, PerChildInstance } from '@spinajs/di';
import { Config, Configuration, FrameworkConfiguration } from '@spinajs/configuration';

export function configurationOf(values: Record<string, unknown>) {
  // Validation writes defaults into the tree: each load gets a fresh copy.
  const json = JSON.stringify(values);
  return class SpecConfiguration extends FrameworkConfiguration {
    constructor() {
      super();
      this.Env = 'test';
    }

    protected loadSources(): void {
      this.Sources = [];
    }

    protected onLoad(): unknown {
      return JSON.parse(json) as unknown;
    }
  };
}

export async function withConfiguration<T>(values: Record<string, unknown>, run: (container: IContainer) => Promise<T>): Promise<T> {
  const container = DI.child();
  container.register(configurationOf(values)).as(Configuration);
  container.register(InvoiceNumbering).asSelf();
  try {
    await container.resolve(Configuration);
    return await run(container);
  } finally {
    await container.dispose();
  }
}

@PerChildInstance()
export class InvoiceNumbering {
  @Config('invoices.prefix', { defaultValue: 'INV' })
  protected Prefix: string;

  public format(sequence: number) {
    return `${this.Prefix}-${String(sequence).padStart(5, '0')}`;
  }
}

async function main() {
  const custom = await withConfiguration({ invoices: { prefix: 'FV' } }, async (c) => c.resolve(InvoiceNumbering).format(42));
  const fallback = await withConfiguration({}, async (c) => c.resolve(InvoiceNumbering).format(42));
  console.log(custom, fallback); // FV-00042 INV-00042
}

void main();
```

## How it works

- `loadSources()` normally resolves every registered `ConfigurationSource`. With `this.Sources = []` no file is read; `onLoad()` is merged over this package's defaults instead.
- The rest of the boot is unchanged: protocols resolve, every schema registered in the child or an ancestor checks the tree and fills defaults, and a bad value rejects the resolve with `InvalidConfiguration`.
- `@Config` reads the configuration of the nearest container that registers one, starting from the container that built the instance. `InvoiceNumbering` is per child, so each child builds its own instance, which reads that child's values.
- `dispose()` drops the child with its configuration and services; the root stays as it was.

See [Replacing the configuration service](../09-replacing-the-configuration-service.md) and [Injecting config values](../07-injecting-config-values.md#how-it-works).

## Variations

- **Test that bad config fails.** With the `mailer` schema of [the first recipe](01-validated-config-section.md) registered, expect the resolve to reject and assert on the violations:

  ```ts
  const err = await withConfiguration({ mailer: { retryCount: -1 } }, async () => undefined).catch((e: unknown) => e);
  // err instanceof InvalidConfiguration, err.violations[0].path === 'mailer.retryCount'
  ```

- **Config files from a fixtures folder.** Keep the file sources and point them at test files: `DI.resolve(Configuration, [{ cfgCustomPaths: [join(__dirname, 'fixtures', 'config')] }])`. Files of the project and of installed packages load as well.
- **Objects built with `new`.** An instance created with `new` reads the root configuration. `bindConfigurationContainer(new InvoiceNumbering(), container)` makes it read the child's.
- **A worker process.** The same subclass, with the tree the parent sends instead of test values; see [Worker process with config sent by the parent](../09-replacing-the-configuration-service.md#worker-process-with-config-sent-by-the-parent).
- **Code-only defaults.** `DI.register(values).asValue('__configuration__')` adds package defaults without a subclass; files and `onLoad()` override them.

## Pitfalls

- **One shared values object.** Returning the same object from every `onLoad()` leaks defaults that validation wrote into it from one test to the next. Return a fresh copy, as above.
- **A root singleton reads the root.** A service with the default singleton lifetime, cached in the root, reads the root configuration even when resolved through the child. Make it `@PerChildInstance()` and register it in the child.
- **`cfg()` and `service()`.** They always read the root configuration, never a child's. Code under test that uses them needs the values in the root.
- **Registering after the first resolve.** A resolved configuration stays cached in its container. Register the class before `resolve(Configuration)`, in a new child for each scenario.
- **No source anywhere.** `resolve()` throws `InvalidOperation` when no `ConfigurationSource` is registered in the container or an ancestor. Importing `@spinajs/configuration` registers the file sources in the root, which is enough even when your subclass skips them.

## See also

- [Replacing the configuration service](../09-replacing-the-configuration-service.md)
- [Injecting config values](../07-injecting-config-values.md)
- [Custom configuration sources](../04-custom-configuration-sources.md#the-__configuration__-value)
- [Give your module a validated config section](01-validated-config-section.md)
