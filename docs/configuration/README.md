# `@spinajs/configuration`

Loads the settings of an app from JS and JSON files and from other sources, merges them into one tree and checks it at boot against the JSON schemas you and the packages register. Your services read values with `@Config` or `get()`, or get the implementation a value names.

## Install

```sh
npm install @spinajs/configuration
```

## Features

### Loading, checking and reading

| Feature | What it does |
| --- | --- |
| [Configuration service](01-configuration-service.md) | Read, set, merge and reload values; choose the app and extra config directories at boot |
| [Config files](03-config-files.md) | Put settings in JS or JSON files; which directories are searched and which file wins |
| [Environments](02-environments.md) | Load other files in development and production; how `APP_ENV` or `--env` picks them |
| [Schema validation](06-schema-validation.md) | Write a JSON schema that fills defaults, converts types and stops the boot on a bad value |
| [Injecting config values](07-injecting-config-values.md) | Read a value through a class property with `@Config`, or in a function with `cfg()` |
| [Config-selected services](08-config-selected-services.md) | Pick the implementation of a service, or a list of them, by its name in the config |

### Sources

| Feature | What it does |
| --- | --- |
| [Custom configuration sources](04-custom-configuration-sources.md) | Write a source for a database, a remote service or another file format; or use an object |
| [Config var protocols](05-config-var-protocols.md) | Turn strings such as `vault://db` into values; needs a protocol you install or write |
| [Configuration branches](11-configuration-branches.md) | Give a region or a tenant its own values over the shared ones; needs a branch resolver |

### Other runtimes and tools

| Feature | What it does |
| --- | --- |
| [Replacing the configuration service](09-replacing-the-configuration-service.md) | Write a subclass with values from code, for tests, workers or one child container |
| [Browser configuration](10-browser-configuration.md) | Use the service in a browser bundle; without config files, schemas and protocols |
| [Manifest settings](12-manifest-settings.md) | For packages and hosts: read or decide in code whether the app uses its build manifest |
| [Recipes](recipes/README.md) | Step-by-step guides, from checked settings and secrets to runtime changes and test values |

## Quick start

A config file `config/mailer.js` in your project:

```js
export default {
  mailer: {
    fromAddress: 'no-reply@example.com',
    retryCount: 3,
  },
};
```

Boot the configuration and read it:

```ts sample
import { DI } from '@spinajs/di';
import { Config, Configuration } from '@spinajs/configuration';

class Mailer {
  @Config('mailer.fromAddress', { defaultValue: 'no-reply@localhost' })
  protected From: string;

  public describe() {
    return `sending as ${this.From}`;
  }
}

async function main() {
  const configuration = await DI.resolve(Configuration);
  const retries = configuration.get<number>('mailer.retryCount', 1);

  const mailer = DI.resolve(Mailer);
  console.log(mailer.describe(), retries);
}

void main();
```

## Not in this package

It does not watch config files for changes. It ships no protocol, no database source and no HTTP endpoints for settings: those are packages of their own, listed under [Related packages](#related-packages).

## Typed paths

`Configuration.get()` and `@Config()` return the declared type for every path listed in the `ConfigPaths` interface of `@spinajs/configuration-common`. Paths that are not declared keep the untyped `get<T>(path, defaultValue?)` overload.

```ts
declare module '@spinajs/configuration-common' {
  interface ConfigPaths {
    'hooks.timeoutMs': number;
  }
}

const timeout = config.get('hooks.timeoutMs'); // number
```

`spinajs generate:config-types` writes these declarations from the config module schemas in `app.manifest.json`: one entry per module, one per nested property. Include the generated file in the package's `tsconfig.json`.

The compiler does not report a default of another type: `config.get('hooks.timeoutMs', 'x')` falls back to the untyped `get<T>()` and returns a `string`.

## Related packages

- [`@spinajs/configuration-common`](../configuration-common/README.md): the contracts this package implements, and the `format()` template helper. This package re-exports all of it, so import both from `@spinajs/configuration`.
- [`@spinajs/di`](../di/README.md): the container every service, source, protocol and schema here is registered in.
- [`@spinajs/configuration-db-source`](../configuration-db-source/README.md): a `ConfigurationSource` that loads rows from a database table, and the `expose` options of `@Config`.
- [`@spinajs/configuration-fs-protocol`](../configuration-fs-protocol/README.md): the `fs-path://` protocol.
- [`@spinajs/configuration-aws-secretmanager-protocol`](../configuration-aws-secretmanager-protocol/README.md): AWS Secrets Manager and Parameter Store protocols.
- [`@spinajs/configuration-http`](../configuration-http/README.md): HTTP endpoints to read and edit exposed configuration.
- [`@spinajs/validation`](../validation/README.md): the general-purpose validator; configuration schemas use their own Ajv instance, described in [Schema validation](06-schema-validation.md).
