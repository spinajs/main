# Client and table provisioning

On boot, `DynamoDbSessionProvider.resolve()` builds the `DynamoDBClient`, creates the session table when it does not exist, and turns on its TTL. Set `createTable: false` when infrastructure code creates the table. Override `createClient` to change the client (retries, instrumentation, credentials).

## How it works

DI calls `resolve()` once, when the singleton store is first resolved (usually while `DefaultSessionIssuer` is being built):

1. **Table name.** A missing `authn.session.aws.table` fails the boot with `InvalidOption('DynamoDbSessionProvider: authn.session.aws.table is required')`; the schema refuses an empty one with `InvalidConfiguration`.
2. **Client.** `createClient(cfg)` gets `authn.session.aws.config` as it is and returns the client; the default is `new DynamoDBClient(cfg)`. The result goes to the protected `DynamoDb` field.
3. **Table.** Unless `createTable` is `false`, `DynamoDbTables` of [`@spinajs/dynamodb`](../dynamodb/README.md) makes the table ready:
   1. It looks the table up. A missing one is created: hash key `SessionId` (`S`), on-demand billing.
   2. While the table is being created, it waits, up to 120 seconds.
   3. It turns on TTL on the `Expiration` attribute, unless TTL is on.
4. **Shutdown.** `dispose()` calls `DynamoDb.destroy()`.

An existing table is used as it is: the store does not check its key schema or billing mode.

```mermaid
sequenceDiagram
  participant DI
  participant Store as DynamoDbSessionProvider
  participant Tables as DynamoDbTables
  participant DDB as DynamoDB
  DI->>Store: resolve()
  Store->>Store: createClient(cfg)
  opt createTable
    Store->>Tables: ensure(client, table)
    Tables->>DDB: DescribeTable
    opt table missing
      Tables->>DDB: CreateTable
    end
    opt table is CREATING
      Tables->>DDB: DescribeTable until ACTIVE (max 120 s)
    end
    Tables->>DDB: DescribeTimeToLive
    opt TTL off
      Tables->>DDB: UpdateTimeToLive Expiration
    end
  end
```

## Configuration

| Key | Type | Default | Allowed values | Meaning |
| --- | --- | --- | --- | --- |
| `authn.session.aws.table` | `string` | none | any DynamoDB table name | Table to create and use. |
| `authn.session.aws.config` | `DynamoDBClientConfig` | `{}` | client config object | Argument of `createClient`. |
| `authn.session.aws.createTable` | `boolean` | `true` | | Create the table and turn on its TTL at boot. `false` sends no table command at all. |

```ts
authn: {
  session: {
    aws: {
      table: 'app_sessions',
      createTable: false,
      config: { region: 'eu-central-1' },
    },
  },
}
```

## Services and extension points

| Service | DI token and lifetime | Default implementation | Alternatives | How to replace or extend |
| --- | --- | --- | --- | --- |
| Client factory `createClient(cfg: DynamoDBClientConfig): DynamoDBClient` | Protected method of the `SessionProvider` singleton; called once in `resolve()`. | `new DynamoDBClient(cfg)` | none | Override in a subclass; return a `DynamoDBClient` or a subclass of it (the paging of the AWS SDK refuses any other object), or call `super.createClient()` with a changed config. The client must come from the same installed copy of `@aws-sdk/client-dynamodb` as this package (`npm ls @aws-sdk/client-dynamodb` shows one version), or be built with `super.createClient()`. |
| Table creation | `DynamoDbTables` of [`@spinajs/dynamodb`](../dynamodb/README.md), injected; singleton. | On-demand table keyed by `SessionId`, TTL on `Expiration` | none | Set `createTable: false` and create the table yourself, for example for tags, encryption, indexes or provisioned capacity. |

The subclass is registered and selected like any store: `@Injectable(SessionProvider)` and `authn.session.service` set to its class name. See [Selecting the store](01-dynamodb-session-store.md#selecting-the-store).

### Client factory: custom implementation

Override `createClient` to add request middleware or credentials that a plain config object cannot express.

```ts sample
import { DynamoDbSessionProvider } from '@spinajs/session-provider-dynamodb';
import { SessionProvider } from '@spinajs/authn-session';
import { Injectable } from '@spinajs/di';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';

// Config: authn.session.service = 'ResilientDynamoSessionStore'
@Injectable(SessionProvider)
export class ResilientDynamoSessionStore extends DynamoDbSessionProvider {
  protected createClient(cfg: DynamoDBClientConfig): DynamoDBClient {
    const client = super.createClient({ ...cfg, maxAttempts: 5, retryMode: 'adaptive' });

    // Log every session-store call that takes longer than 200 ms.
    client.middlewareStack.add(
      (next, context) => async (args) => {
        const started = Date.now();
        const result = await next(args);
        const took = Date.now() - started;
        if (took > 200) {
          this.Log.warn(`Slow DynamoDB ${String(context.commandName)} on ${this.Table}: ${took} ms`);
        }
        return result;
      },
      { step: 'initialize', name: 'slowSessionCallLog' },
    );

    return client;
  }
}
```

In a test, return the `FakeDynamo` of [`@spinajs/dynamodb/testing`](../dynamodb/README.md) from `createClient`.

## Important behaviour

- **Several instances may boot at the same time on a new table.** The ones that come second accept the table and the TTL of the first.
- **The boot can wait up to 120 seconds** while a new table is being created. It does not wait for a table that is being changed, because DynamoDB serves it.
- **TTL on another attribute stays.** The store logs a warning. Sessions still end on time, but DynamoDB never deletes their items.
- **A TTL setting that cannot be read stays.** When `DescribeTimeToLive` fails, the store logs a warning and boots.
- **With `createTable: false` a missing table does not fail the boot.** The first call that needs a session fails with the `ResourceNotFoundException` of the AWS SDK.

## Best practices

- Create the table with infrastructure code in production and set `createTable: false`, so the app role needs no table permission. See [Provision the session table with least-privilege IAM](recipes/02-provision-the-table-with-least-privilege-iam.md).
- Keep `createClient` overrides calling `super.createClient()` with a changed config; you keep the default construction if it changes.
- Use the `endpoint` key of `authn.session.aws.config` for DynamoDB Local instead of overriding `createClient`.
- On AWS leave `credentials` out, so the instance or task role signs. Elsewhere, take the keys from a secret: see [Keep secrets out of config files](../configuration/recipes/03-keep-secrets-out-of-files.md).

## Patterns and antipatterns

```ts
// Don't: a table without SessionId as the string hash key; every store call fails.
KeySchema: [{ AttributeName: 'Id', KeyType: 'HASH' }]

// Do
KeySchema: [{ AttributeName: 'SessionId', KeyType: 'HASH' }]
```

## Related

- [DynamoDB session store](01-dynamodb-session-store.md): the operations that use the client and table.
- [Subject lookup](03-subject-lookup.md): use a secondary index of your own table.
- [`@spinajs/di` service lifecycle](../di/10-service-lifecycle.md): when `resolve()` and `dispose()` of an `AsyncService` run.
