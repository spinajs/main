# Give your module a validated config section

Your service needs settings: a sender address, a retry count, a timeout. Put them in a config file, describe them with a JSON schema, and read them with `@Config`. The schema fills defaults, converts strings to numbers and stops the boot with one readable error when a value is wrong.

## When to use

- You write a service or a package that needs settings.
- Values come from files, environment variables or other sources, and you want them checked once, at startup.
- You want one place for defaults instead of `?? 3` scattered over the code.

## What you need

- Packages: `@spinajs/configuration`, `@spinajs/di`
- A config folder your app already loads: `src/config` or `config` in your project (see [Search directories](../03-config-files.md#search-directories)).

## Steps

1. Write the config file. One top-level key per file, named like the file. A `.js` file can read environment variables:

```js
// config/mailer.js
export default {
  mailer: {
    fromAddress: 'no-reply@shop.example.com',
    retryCount: process.env.MAILER_RETRIES,
  },
};
```

2. Describe the section with a schema. `$configurationModule` names the dotted path it checks, `$id` names it in error messages. Put the defaults here.
3. Register the schema twice: with `registerConfigurationSchemaAtImport` at the top of the module, so a module loaded after boot is still checked, and with `registerConfigurationSchema` in a `Bootstrapper`, because `DI.clearCache()` drops the import-time registration.
4. Read the values with `@Config(path)` in your service.
5. Resolve the configuration first in your entry point, and print the violations when it fails.

```ts sample
import { AsyncService, Bootstrapper, DI, Injectable } from '@spinajs/di';
import {
  Config,
  Configuration,
  InvalidConfiguration,
  registerConfigurationSchema,
  registerConfigurationSchemaAtImport,
} from '@spinajs/configuration';

export const MAILER_SCHEMA = {
  $id: 'shop/mailer.configuration.schema.json',
  $configurationModule: 'mailer',
  type: 'object',
  properties: {
    fromAddress: { type: 'string', format: 'email' },
    retryCount: { type: 'integer', minimum: 0, maximum: 10, default: 3 },
    timeoutMs: { type: 'integer', minimum: 100, default: 5000 },
  },
  required: ['fromAddress'],
};

registerConfigurationSchemaAtImport(MAILER_SCHEMA);

@Injectable(Bootstrapper)
export class MailerConfigBootstrapper extends Bootstrapper {
  public bootstrap(): void {
    registerConfigurationSchema(MAILER_SCHEMA);
  }
}

@Injectable()
export class Mailer extends AsyncService {
  @Config('mailer.fromAddress')
  protected From: string;

  // Always a number: the schema coerces MAILER_RETRIES and fills 3 when it is unset.
  @Config('mailer.retryCount')
  protected RetryCount: number;

  @Config('mailer.timeoutMs')
  protected TimeoutMs: number;

  public describe() {
    return `from ${this.From}, ${this.RetryCount} retries, ${this.TimeoutMs} ms timeout`;
  }
}

async function main() {
  try {
    await DI.resolve(Configuration);
  } catch (err) {
    if (!(err instanceof InvalidConfiguration)) throw err;
    for (const v of err.violations) {
      console.error(`config ${v.path}: ${v.message} [${v.schema}]`);
    }
    process.exit(1);
  }

  const mailer = await DI.resolve(Mailer);
  console.log(mailer.describe());
}

void main();
```

With `MAILER_RETRIES=42` the boot stops with `config mailer.retryCount: must be <= 10 [shop/mailer.configuration.schema.json]`. With `MAILER_RETRIES=7` the service reads the number `7`.

## How it works

- At boot, `FrameworkConfiguration` merges every source into one tree, then checks each registered schema against the section at its `$configurationModule`.
- The validator is Ajv with `useDefaults`, `coerceTypes` and `removeAdditional`: it fills missing values from `default`, turns `'7'` into `7` for an `integer`, and removes undeclared keys where the schema sets `additionalProperties: false`.
- Every violation of every schema is collected into one `InvalidConfiguration`. Its `violations` list has the full path, the message and the schema name of each bad value.
- `@Config` replaces the property with a getter. Each read calls `configuration.get(path)`, so the property always shows the current value.

See [Schema validation](../06-schema-validation.md) and [Injecting config values](../07-injecting-config-values.md) for the full rules.

## Variations

- **Typed paths.** Declare your paths once, and `get()` and `@Config` return the declared type without a type argument:

  ```ts
  declare module '@spinajs/configuration-common' {
    interface ConfigPaths {
      'mailer.retryCount': number;
    }
  }

  const retries = configuration.get('mailer.retryCount'); // number
  ```

  `spinajs generate:config-types` writes these declarations from the schemas in `app.manifest.json`; see [Typed paths](../README.md#typed-paths).

- **Read outside a class.** `cfg<string>('mailer.fromAddress')` reads the root configuration from a plain function, after it has resolved. It throws `InvalidArgument` when the value is `null` or `undefined`. `_cfg(path)` returns a function that reads it later.
- **Refuse unknown keys.** `additionalProperties: false` removes an unknown key and logs a warning with a "did you mean" hint. To fail instead, list the allowed keys with `propertyNames: { enum: ['fromAddress', 'retryCount', 'timeoutMs', '__file__'] }`; see [Removed keys](../06-schema-validation.md#removed-keys).
- **Derived values.** A section may carry a `configure()` function. It runs after validation with `this` bound to the configuration; see [Configure hooks](../01-configuration-service.md#configure-hooks).

## Pitfalls

- **A `required` key with no file.** When no source sets `mailer` at all, the schema checks `{}`; with a `required` key that fails, so the section stays `undefined` and only a warning is logged. The boot goes on. A file that sets `mailer` without `fromAddress` does fail the boot.
- **Defaults in `@Config`.** `@Config('mailer.retryCount', { defaultValue: 3 })` is visible only to that property. Put the default in the schema, so `get()` and other readers agree.
- **A field initializer.** `@Config('mailer.retryCount') RetryCount = 3;` breaks the getter. Leave the field uninitialized.
- **Reading in the constructor.** The container is not injected yet there, so `@Config` reads the root configuration. Read it in `resolve()` or later.
- **`required` in `@Config` options.** It is stored for admin screens and not enforced. Use `required` in the schema.

## See also

- [Schema validation](../06-schema-validation.md)
- [Injecting config values](../07-injecting-config-values.md)
- [Config files](../03-config-files.md)
- [Use different values per environment](02-values-per-environment.md)
- [Change settings at runtime safely](06-change-settings-at-runtime.md)
