# Load secrets and settings from AWS into your config

Keep passwords and API keys in AWS Secrets Manager and shared settings in Parameter Store, and write only a reference in your config files. When the configuration loads, `aws-secrets://` and `aws-parameters://` strings are replaced with the values from AWS, so services read them like any other config key.

## When to use

- Database credentials, API keys or signing keys must not live in the repository.
- Several services share settings (queue URLs, limits, endpoints) that operations change in Parameter Store.
- One config file should work in every account: only the secret names differ, not the code.

## What you need

- Packages: `@spinajs/configuration-aws-secretmanager-protocol`, `@spinajs/configuration`, `@spinajs/di`
- AWS credentials and a region from the standard SDK chain (`AWS_*` environment variables, shared config files, an instance or task role).
- IAM permissions for the runtime role: `secretsmanager:GetSecretValue` on the secrets, `ssm:GetParameter` for single parameters, `ssm:GetParametersByPath` for `/*` reads, and `kms:Decrypt` when a customer managed key encrypts them.

## Steps

1. Store the values in AWS. This recipe uses one JSON secret and a few parameters:

   | Store | Name | Type | Value |
   | --- | --- | --- | --- |
   | Secrets Manager | `prod/orders/db` | secret string | `{"host":"<db-host>","username":"<db-user>","password":"<db-password>"}` |
   | Parameter Store | `/prod/orders/settings/queue/url` | `String` | `<queue-url>` |
   | Parameter Store | `/prod/orders/settings/queue/batchSize` | `String` | `25` |
   | Parameter Store | `/prod/orders/currencies` | `StringList` | `EUR,PLN,USD` |

2. Reference them in a config file. Add the client options under `aws.secretsManager` and `aws.parameterStore`; every key there except `cacheTtl` goes to the AWS SDK client.

   ```js
   // config/orders.js
   export default {
     orders: {
       db: {
         host: 'aws-secrets://prod/orders/db#host',
         user: 'aws-secrets://prod/orders/db#username',
         password: 'aws-secrets://prod/orders/db#password',
       },
       // every parameter under /prod/orders/settings, as a nested object
       settings: 'aws-parameters://prod/orders/settings/*',
       // a single hierarchical name needs its leading slash: three slashes in total
       currencies: 'aws-parameters:///prod/orders/currencies',
     },
     aws: {
       secretsManager: { region: 'eu-central-1' },
       parameterStore: { region: 'eu-central-1' },
     },
   };
   ```

3. Import the package once in a config file, so that the `spinajs` commands see it too. The import registers both protocols in DI.

4. Read the values. `@Config` properties and `Configuration.get()` return the values fetched from AWS.

```ts sample
import '@spinajs/configuration-aws-secretmanager-protocol';
import { Config, Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';

class OrdersDatabase {
  @Config('orders.db.host')
  protected Host: string;

  @Config('orders.db.user')
  protected User: string;

  @Config('orders.db.password')
  protected Password: string;

  public connectionString() {
    return `postgres://${this.User}:${encodeURIComponent(this.Password)}@${this.Host}/orders`;
  }
}

async function main() {
  // Resolving the configuration loads config/*.js and fetches every aws-* value.
  const config = await DI.resolve(Configuration);

  const queueUrl = config.get<string>('orders.settings.queue.url');
  // Parameter Store values are strings; convert numbers yourself.
  const batchSize = Number(config.get<string>('orders.settings.queue.batchSize'));
  const currencies = config.get<string[]>('orders.currencies');

  console.log(queueUrl, batchSize, currencies);
  // <queue-url> 25 [ 'EUR', 'PLN', 'USD' ]

  return DI.resolve(OrdersDatabase).connectionString();
}

void main();
```

## How it works

1. `FrameworkConfiguration.load()` merges the config files, then calls `loadProtocolVars()`, which walks the tree and hands every `aws-secrets://` string to `AwsSecretsManagerVarProtocol` and every `aws-parameters://` string to `AwsParameterStoreVarProtocol`.
2. Each protocol builds its SDK client on its first call, from `aws.secretsManager` or `aws.parameterStore` in the merged tree.
3. `#host`, `#username` and `#password` read keys of one JSON secret. The three keys share one cache entry, so the secret is fetched once.
4. `/*` sends `GetParametersByPath` (recursive, paginated) and folds the names under the path into a nested object: `/prod/orders/settings/queue/url` becomes `settings.queue.url`.
5. A `StringList` read by its own name comes back as `string[]`.
6. Schema validation and `configure()` hooks run after the values are resolved, so they see the real values.

The full flow is in [Secrets Manager protocol](../01-secrets-manager-protocol.md#how-it-works) and [Parameter Store protocol](../02-parameter-store-protocol.md#how-it-works).

## Variations

- **Pin a version.** `aws-secrets://prod/orders/db?versionStage=AWSPREVIOUS#password` reads the previous version during a rollback; `?versionId=<version-id>` reads an exact one. For a parameter, append the AWS selector to the name: `aws-parameters:///prod/orders/currencies:3`.
- **Secret by ARN.** The id may be a full ARN, `aws-secrets://arn:aws:secretsmanager:<region>:<account-id>:secret:<name>`; colons are kept.
- **Binary secret.** A `SecretBinary` comes back as a base64 string. Decode it with `Buffer.from(value, 'base64')`.
- **Encrypted ciphertext.** `?withDecryption=false` returns a `SecureString` parameter undecrypted; decryption is on by default.
- **Local emulator.** Point the clients at an emulator with an SDK option: `aws: { secretsManager: { region: 'eu-central-1', endpoint: 'http://localhost:4566' } }`.
- **Second account or typed values.** Subclass a protocol to serve another scheme with its own client, or to convert hierarchy strings into numbers and booleans. See [Extending the AWS protocols](../05-replacing-and-extending-the-aws-protocols.md).

## Pitfalls

- **Forgetting the import.** Without `import '@spinajs/configuration-aws-secretmanager-protocol'` neither protocol is registered: the configuration logs a warning and the raw string stays in the config.
- **Two slashes on a hierarchical name.** `aws-parameters://prod/orders/currencies` asks AWS for `prod/orders/currencies`, which is a different name from `/prod/orders/currencies`. Only the `/*` form adds the leading slash for you.
- **Expecting numbers.** Every value is a string, except a `StringList` read by name. `batchSize` is `'25'` until you convert it or a [schema](../../configuration/06-schema-validation.md) coerces it.
- **JSON without `#key`.** A secret holding JSON comes back as one string. Add `#key` (`#replica.host` for nesting) to get a single value.
- **Protocol strings inside `aws.*`.** The client options are read from the tree while other values are still loading, so `region: 'aws-parameters://...'` reaches the SDK unresolved. Keep `aws.secretsManager` and `aws.parameterStore` literal.
- **A failed fetch stops the boot.** The load throws `InvalidConfiguration` naming the key, unless the reference has `?optional=true` or `?default=`. See [Run locally without AWS and fail fast in production](02-fallbacks-and-startup-check.md).

## See also

- [Secrets Manager protocol](../01-secrets-manager-protocol.md)
- [Parameter Store protocol](../02-parameter-store-protocol.md)
- [Config var protocols in `@spinajs/configuration`](../../configuration/05-config-var-protocols.md)
- [Config files](../../configuration/03-config-files.md)
- [Injecting config values](../../configuration/07-injecting-config-values.md)
