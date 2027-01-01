# `@spinajs/configuration-aws-secretmanager-protocol`

Resolves [SpinaJS](https://github.com/spinajs) configuration values from **AWS Secrets Manager**
and **AWS Systems Manager Parameter Store** using custom configuration protocols.

Any string in your configuration that starts with a registered protocol is replaced, at load time,
with the value fetched from AWS.

## Usage

Import the package once in a config file, so that the `spinajs` commands see it too. The import registers both protocols:

```ts
import '@spinajs/configuration-aws-secretmanager-protocol';
```

```js
// config/db.js
export default {
  db: {
    password: 'aws-secrets://prod/db/credentials#password', // one key of a JSON secret
    endpoint: 'aws-parameters:///prod/db/endpoint',
  },
  // options of the AWS SDK clients; credentials follow the standard SDK chain
  aws: {
    secretsManager: { region: 'eu-central-1' },
    parameterStore: { region: 'eu-central-1' },
  },
};
```

## Documentation

Full documentation lives in [`docs/configuration-aws-secretmanager-protocol/`](../../docs/configuration-aws-secretmanager-protocol/README.md):

- [Secrets Manager protocol](../../docs/configuration-aws-secretmanager-protocol/01-secrets-manager-protocol.md)
- [Parameter Store protocol](../../docs/configuration-aws-secretmanager-protocol/02-parameter-store-protocol.md)
- [Fallbacks and failures](../../docs/configuration-aws-secretmanager-protocol/03-fallbacks-and-failures.md)
- [Caching](../../docs/configuration-aws-secretmanager-protocol/04-caching.md)
- [Extending the AWS protocols](../../docs/configuration-aws-secretmanager-protocol/05-replacing-and-extending-the-aws-protocols.md)
- [Writing a custom protocol](../../docs/configuration-aws-secretmanager-protocol/06-writing-a-custom-protocol.md)
