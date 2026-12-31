# Set up the DynamoDB store with DynamoDB Local

Keep the cached verdicts and domain lists of `@spinajs/email-verification` in one DynamoDB table, and develop against DynamoDB Local on your machine. Every app process and the `spinajs` CLI then share the same lists, and the store creates its table and TTL on first boot.

## When to use

- Your app runs on AWS and needs a shared email-verification store without running a database.
- More than one process checks addresses, or you edit the lists with `npx spinajs email-verification:*`.
- You want to work on signup checks locally without an AWS account.

## What you need

- Packages: `@spinajs/email-verification`, `@spinajs/email-verification-dynamodb`, `@spinajs/log`
- Docker, to run DynamoDB Local (or any other DynamoDB-compatible endpoint).
- The verifier setup of [`@spinajs/email-verification`](../../email-verification/README.md); this recipe only changes where it stores its data.

## Steps

1. Install the packages.

```sh
npm install @spinajs/email-verification @spinajs/email-verification-dynamodb @spinajs/log
```

2. Start DynamoDB Local. `-sharedDb` makes it keep one database for every access key and region, so the app and the AWS CLI see the same table.

```sh
docker run --rm -p 8000:8000 amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory -sharedDb
```

3. Select the store in a config module. Import the store package there, not in your app's entry module: the `spinajs` CLI loads config files but not your entry module, so this is the only place both processes register the store. Import `@spinajs/log` there too: without a log package neither process writes log lines, for example when the store skips a damaged list.

```js
// config/email-verification.js
import '@spinajs/email-verification-dynamodb';
import '@spinajs/log';

export default {
  emailVerification: {
    enabled: true,
    store: 'DynamoDbEmailVerificationStore',
    dynamodb: {
      table: 'shop-email-verification',
    },
  },
};
```

4. Point the client at DynamoDB Local in the development file. `emailVerification.dynamodb.config` is passed unchanged to `new DynamoDBClient(config)`, so every AWS SDK v3 client option works here. The SDK needs a region and credentials even for a local endpoint; DynamoDB Local accepts any values.

```js
// config/email-verification.dev.js
export default {
  emailVerification: {
    dynamodb: {
      config: {
        endpoint: 'http://localhost:8000',
        region: 'eu-central-1',
        credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
      },
    },
  },
};
```

This file loads when the environment is `dev` or `development`, or when none is set. See [Use different values per environment](../../configuration/recipes/02-values-per-environment.md).

5. Check addresses as usual. The first resolve of the store creates the table, waits until it exists and enables TTL.

```ts sample
import { DI } from '@spinajs/di';
import { EmailVerification } from '@spinajs/email-verification';
import '@spinajs/email-verification-dynamodb';

export async function acceptSignupEmail(address: string): Promise<boolean> {
  const verification = await DI.resolve(EmailVerification);
  const result = await verification.check(address);

  if (!result.allowed) {
    console.warn(`signup refused for domain ${result.domain ?? '(invalid)'}: ${result.reason} (${result.source})`);
  }

  return result.allowed;
}
```

6. Fill the lists and look at what the table holds. The CLI writes to the same table as the app.

```sh
npx spinajs email-verification:sync
npx spinajs email-verification:block throwaway.example
npx spinajs email-verification:list --kind block --source admin
aws dynamodb get-item --endpoint-url http://localhost:8000 --region eu-central-1 \
  --table-name shop-email-verification --key '{"pk":{"S":"S#index"}}'
```

The AWS CLI also needs some credentials, for example `AWS_ACCESS_KEY_ID=local` and `AWS_SECRET_ACCESS_KEY=local` in the environment.

## How it works

- Importing the package registers `DynamoDbEmailVerificationStore` under the `EmailVerificationStore` token. `emailVerification.store` picks it by class name.
- On `resolve()` the store builds the client from `emailVerification.dynamodb.config`. With `createTable: true` (the default) it looks the table up and creates it when missing: string hash key `pk`, on-demand billing. It waits up to 120 s while the table is being created, and enables TTL on the `ExpiresAt` attribute.
- Everything lives in that one table, told apart by the `pk` prefix: `V#` verdicts, `S#` list manifests and the source index, `C#` chunks of domains, `L#version` the list version, `M#` sync state. The store uses `GetItem`, `PutItem` and `DeleteItem` only.
- A cached verdict carries `ExpiresAt` in epoch seconds, and DynamoDB TTL deletes it later. A read ignores a verdict whose `ExpiresAt` has passed, so expiry does not depend on when TTL runs.
- A domain list larger than the 400 KB item limit is split into chunk items of up to about 300 KB. An edit writes a new generation of chunks and swaps it in with a conditional write, so a reader sees the old list or the new one, never a mix.

Details: [DynamoDB store](../01-dynamodb-store.md), with the full [item layout](../01-dynamodb-store.md#item-layout).

## Variations

- **Develop against a real AWS table.** Drop the `endpoint` and `credentials` keys and keep `region`. The SDK then finds credentials the usual way, for example from `AWS_PROFILE` or the `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` environment variables. Use a table name of its own, such as `shop-email-verification-dev`.
- **Client options.** Any `DynamoDBClientConfig` key goes into `config`, for example `maxAttempts: 5` for more SDK retries.
- **Tests without DynamoDB.** Leave `emailVerification.store` at its default, `MemoryEmailVerificationStore`, in the test configuration. It needs no table and keeps nothing between runs.

## Pitfalls

- **Store selected in a `FrameworkConfiguration` subclass only.** The CLI never runs that class, so `email-verification:*` commands cannot resolve the store. Keep the import and the `emailVerification` keys in a config file, as in step 3. See [The store package in the CLI process](../../email-verification/05-cli.md#the-store-package-in-the-cli-process).
- **DynamoDB Local without `-sharedDb`.** It keeps a separate database per access key and region. The app and the AWS CLI with different values then see different tables, and the table looks empty.
- **`-inMemory` loses the table on restart.** The store creates it again on the next boot, but the lists are gone: run `email-verification:sync` again.
- **DynamoDB Local not running.** With `createTable: true` the table check in `resolve()` throws, so the store and `EmailVerification` fail to resolve. Start the container first.
- **A table name under 3 characters** fails config validation at boot.

## See also

- [DynamoDB store](../01-dynamodb-store.md)
- [Run the store on a table you provision](02-run-on-a-provisioned-table.md)
- [Choosing a store](../../email-verification/06-choosing-a-store.md)
- [Domain lists and sync](../../email-verification/04-domain-lists-and-sync.md)
- [Configuration](../../email-verification/02-configuration.md#store-settings)
