# `@spinajs/configuration-common`

The contracts of SpinaJS configuration and its `${...}` text templates. Extend the classes here to add a configuration source, a protocol or a configuration service without depending on the Node implementation. `format()` fills in the placeholders of log lines and file paths.

## Install

```sh
npm install @spinajs/configuration-common
```

## Features

### Templating

| Feature | What it does |
| --- | --- |
| [Templating with `format()`](01-templating.md) | Fill `${name}` placeholders in a text, and leave out a part when its value is missing |
| [Built-in variables](02-built-in-variables.md) | Use the date in any template; in Node also an environment variable, a directory or a UUID |
| [Custom variables](03-custom-variables.md) | Add your own `${...}` variable for every template; replace or remove a built-in one |

### Contracts

| Feature | What it does |
| --- | --- |
| [The `Configuration` service](04-configuration-service.md) | Write your own configuration service, or add hooks to the sections of a config file |
| [Configuration sources](05-configuration-sources.md) | Write a source of config values, or make one from an object; set the order they load in |
| [Config var protocols](06-config-var-protocols.md) | Write a protocol that turns `vault://...` strings into values, at load or on first read |
| [Environment names](07-environment-names.md) | Map `APP_ENV` to the `dev` and `prod` file suffixes; ask whether the app is in production |
| [Configuration branch contracts](08-configuration-branches.md) | Write a resolver that names the region or tenant whose values a read gets |
| [Recipes](recipes/README.md) | Step-by-step guides for templated file paths and log lines, and for your own variables |

## Quick start

```ts sample
import { format } from '@spinajs/configuration-common';

// "17/10/2026 [alice] user logged in"
const line = format({ user: 'alice', message: 'user logged in' }, '${date} [${user}] ${message}');

// "/tmp/spinajs/audit-4120.log" on Linux
const logFile = format({ logger: 'audit' }, '${path:temp}/spinajs/${logger}-${pid}.log');

console.log(line, logFile);
```

The runnable scripts in [`packages/configuration-common/examples/`](../../packages/configuration-common/examples/README.md) show the same features end to end.

## Not in this package

It does not load configuration. The working `Configuration` service, the file sources and schema validation are in [`@spinajs/configuration`](../configuration/README.md), which re-exports everything from this package.

## Entry points

| Import | Resolves to | Contents |
| --- | --- | --- |
| `@spinajs/configuration-common` (Node) | `lib/index.js` | everything |
| `@spinajs/configuration-common` (bundler with the `browser` condition) | `lib/index.browser.js` | everything except the Node-only variables (`env`, `path`, `hostname`, `user`, `platform`, `arch`, `cwd`, `pid`, `uuid`) |
| `@spinajs/configuration-common/browser` | `lib/index.browser.js` | same as above, on any platform, but without the `ConfigPaths` and `ConfigPath` types: import those from the root |

## Extension points at a glance

| Extension point | DI token | Collected by | Page |
| --- | --- | --- | --- |
| `ConfigVariable` | `ConfigVariable`, singleton, root container | `format()`, on every call | [Custom variables](03-custom-variables.md) |
| `Configuration` | `Configuration`, singleton | every `@Config`, `@Autoinject(Configuration)`, `DI.resolve(Configuration)` | [The `Configuration` service](04-configuration-service.md) |
| `ConfigurationSource` | `ConfigurationSource`, singleton | `Configuration.resolve()` | [Configuration sources](05-configuration-sources.md) |
| `StaticConfigurationSource()` | a factory producing a `ConfigurationSource` class | same as above | [Configuration sources](05-configuration-sources.md#staticconfigurationsource-factory) |
| `ConfigVarProtocol` | `ConfigVarProtocol`, singleton, the configuration's container | `Configuration.load()` | [Config var protocols](06-config-var-protocols.md) |
| `ConfigVar` | none: returned from `getVar()` | the configuration proxy, on read | [Config var protocols](06-config-var-protocols.md#configvar-lazy-values) |
| `IConfigEntryOptions` | `declare module '@spinajs/configuration-common'` | `@Config(path, options)` | [The `Configuration` service](04-configuration-service.md#iconfigentryoptions-augmentation) |
| `IConfigurable.configure` | a function on a top-level config section | `Configuration.resolve()` | [The `Configuration` service](04-configuration-service.md#hooks-in-config-files) |
| `IConfigLike.onConfigLoad` | a function on the object a JS config file exports | `JsFileSource` | [The `Configuration` service](04-configuration-service.md#hooks-in-config-files) |
| `ConfigurationBranchResolver` | `ConfigurationBranchResolver`, singleton | `FrameworkConfiguration`, after every load | [Branch contracts](08-configuration-branches.md) |
| `ConfigurationBranchProvider` | `ConfigurationBranchProvider`, singleton | `FrameworkConfiguration`, after every load | [Branch contracts](08-configuration-branches.md) |

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): implements `Configuration` (`FrameworkConfiguration`), ships `JsFileSource` and `JsonFileSource`, validates config with schemas, and re-exports this package.
- [`@spinajs/di`](../di/README.md): the container every extension point here is registered in (`@Injectable`, `Array.ofType`, `DI.unregister`).
- [`@spinajs/configuration-db-source`](../configuration-db-source/README.md): a `ConfigurationSource` (order `999`) that loads exposed entries from the database and augments `IConfigEntryOptions`.
- [`@spinajs/configuration-fs-protocol`](../configuration-fs-protocol/README.md): the `fs-path://` protocol, a lazy `ConfigVarProtocol`.
- [`@spinajs/configuration-aws-secretmanager-protocol`](../configuration-aws-secretmanager-protocol/README.md): the `aws-secrets://` and `aws-parameters://` protocols.
- [`@spinajs/log`](../log/README.md): calls `format()` for target layouts and log file paths.
- [`@spinajs/electron`](../electron/README.md): adds the `${electron-path:...}` variable and an `ElectronRendererConfiguration`.
