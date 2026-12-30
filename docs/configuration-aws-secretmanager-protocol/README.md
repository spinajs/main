# `@spinajs/configuration-aws-secretmanager-protocol`

Reads configuration values from AWS Secrets Manager and AWS Systems Manager Parameter Store. Write an `aws-secrets://` or `aws-parameters://` string in your config, and the value from AWS replaces it while [`@spinajs/configuration`](../configuration/README.md) loads.

## Install

```sh
npm install @spinajs/configuration-aws-secretmanager-protocol
```

Import the package once in a config file, so that the `spinajs` commands see it too. The import registers both protocols in DI.

## Features

| Feature | What it does |
| --- | --- |
| [Secrets Manager protocol](01-secrets-manager-protocol.md) | Read a secret, a given version of it or one key of a JSON secret with `aws-secrets://` |
| [Parameter Store protocol](02-parameter-store-protocol.md) | Read one parameter, a `StringList` or a whole path as an object with `aws-parameters://` |
| [Fallbacks and failures](03-fallbacks-and-failures.md) | Give a default or mark a value optional for when AWS fails; see what happens without |
| [Caching](04-caching.md) | Set how long a fetched value is reused, or clear the cache before a config reload |
| [Extending the AWS protocols](05-replacing-and-extending-the-aws-protocols.md) | Write a subclass with your own SDK client, another AWS account or typed values |
| [Writing a custom protocol](06-writing-a-custom-protocol.md) | Write a protocol for another secret store with the helpers of this package |
| [Recipes](recipes/README.md) | Load secrets, run locally without AWS, fail fast in production, pick up a rotation |

## Quick start

```ts sample
import '@spinajs/configuration-aws-secretmanager-protocol';
import { FrameworkConfiguration } from '@spinajs/configuration';
import { Configuration } from '@spinajs/configuration-common';
import { DI } from '@spinajs/di';

export class AppConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      db: {
        password: 'aws-secrets://prod/db/credentials#password',
      },
      billing: {
        endpoint: 'aws-parameters:///prod/billing/endpoint',
      },
      aws: {
        secretsManager: { region: 'eu-central-1' },
        parameterStore: { region: 'eu-central-1' },
      },
    };
  }
}

export async function bootstrap(): Promise<string> {
  DI.register(AppConfiguration).as(Configuration);
  const config = await DI.resolve<Configuration>(Configuration);
  return config.get<string>('db.password');
}
```

Credentials and region follow the standard AWS SDK chain (`AWS_*` environment variables, shared config files, instance or task roles). Keys under `aws.secretsManager` and `aws.parameterStore` go to the SDK clients.

## Not in this package

It does not watch AWS for changes. A value is fetched when the config loads, and a changed value arrives only with a later `Configuration.load()`, after the [cached one](04-caching.md) expired or was cleared.

## Exports

| Export | Kind | Page |
| --- | --- | --- |
| `AwsSecretsManagerVarProtocol` | class, DI singleton under `ConfigVarProtocol` | [01](01-secrets-manager-protocol.md), [05](05-replacing-and-extending-the-aws-protocols.md) |
| `AwsParameterStoreVarProtocol` | class, DI singleton under `ConfigVarProtocol` | [02](02-parameter-store-protocol.md), [05](05-replacing-and-extending-the-aws-protocols.md) |
| `TtlCache` | class | [04](04-caching.md) |
| `AWS_SECRETS_MANAGER_CONFIGURATION_SCHEMA`, `AWS_PARAMETER_STORE_CONFIGURATION_SCHEMA` | configuration schemas | [04](04-caching.md) |
| `parseAwsPath`, `ParsedAwsPath` | function, interface | [06](06-writing-a-custom-protocol.md) |
| `resolveFallback`, `FallbackResult` | function, interface | [03](03-fallbacks-and-failures.md), [06](06-writing-a-custom-protocol.md) |
| `warnUnknownParams`, `parseBoolParam`, `extractValue`, `assignNested`, `createSdkLogger` | functions | [06](06-writing-a-custom-protocol.md) |

## Related packages

- [`@spinajs/configuration`](../configuration/README.md): `FrameworkConfiguration` walks the config and calls the protocols during `load()`.
- [`@spinajs/configuration-common`](../configuration-common/README.md): defines the `ConfigVarProtocol` contract both protocols implement.
- [`@spinajs/configuration-fs-protocol`](../configuration-fs-protocol/README.md): another `ConfigVarProtocol`, for folder paths inside a file provider.
- [`@spinajs/di`](../di/README.md): registers the protocols and resolves them as `Array.ofType(ConfigVarProtocol)`.
- [`@spinajs/internal-logger`](../internal-logger/README.md): receives the protocols' warnings and the AWS SDK log output.
