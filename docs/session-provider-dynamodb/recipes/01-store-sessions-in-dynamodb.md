# Store sessions in DynamoDB

Keep every login session in one DynamoDB table, so all instances of the app share them and a logout on one instance ends the session on every other. Develop against DynamoDB Local, and let the instance or task role sign the requests in production.

## When to use

- The app runs on AWS with more than one instance, in containers or behind a load balancer.
- You do not want to run a SQL database or Redis only for sessions.
- Sessions must survive a deploy or a restart.

Which store fits which app is covered in [Session stores](../../authn-session/04-session-stores.md).

## What you need

- Packages: `@spinajs/session-provider-dynamodb` (it brings `@spinajs/authn-session`).
- A table name per environment, under `authn.session.aws.table`.
- For development: Docker, to run DynamoDB Local.
- In production: a role with access to the table. [Provision the session table with least-privilege IAM](02-provision-the-table-with-least-privilege-iam.md) lists the actions.

## Steps

1. Install the package.

```sh
npm install @spinajs/session-provider-dynamodb
```

2. Select the store and name the table in the shared config file. Leave `credentials` out: the AWS SDK default chain finds them (environment variables, shared config files, the instance or task role).

```js
// config/authn.js
export default {
  authn: {
    session: {
      service: 'DynamoDbSessionProvider',
      expiration: { service: 'SlidingCappedExpiration', ttl: 30, maxLifetime: 480 },
      aws: {
        table: 'app_sessions_prod',
        config: { region: 'eu-central-1' },
      },
    },
  },
};
```

3. Start DynamoDB Local and point development at it. The store needs some credentials to sign requests; DynamoDB Local accepts any.

```sh
docker run -p 8000:8000 amazon/dynamodb-local
```

```js
// config/authn.dev.js
export default {
  authn: {
    session: {
      aws: {
        table: 'app_sessions_dev',
        config: {
          region: 'local',
          endpoint: 'http://localhost:8000',
          credentials: { accessKeyId: 'local', secretAccessKey: 'local' },
        },
      },
    },
  },
};
```

On the first boot the store finds no table, creates `app_sessions_dev` keyed by `SessionId`, waits until it is `ACTIVE` and turns TTL on for the `Expiration` attribute. No setup script is needed.

4. Import the package once, before anything resolves `SessionIssuer`: the import registers `DynamoDbSessionProvider` under `SessionProvider`. From then on you use sessions only through `SessionIssuer`; the store is never called directly.

```ts sample
import '@spinajs/session-provider-dynamodb';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import type { SessionHandle } from '@spinajs/authn/contracts';

// "Sign out other devices": every instance refuses those sessions on the next request.
export async function signOutOtherDevices(userUuid: string, current: SessionHandle): Promise<number> {
  const issuer = await DI.resolve(SessionIssuer);
  return issuer.revokeAll({ type: 'user', id: userUuid }, { except: current });
}
```

5. Deploy with `APP_ENV=prod`. The shared file applies, with no endpoint and no credentials, so the role of the instance, ECS task or Lambda function signs the requests. See [Use different values per environment](../../configuration/recipes/02-values-per-environment.md) for how the files merge.

## How it works

- `@AutoinjectService` picks the `SessionProvider` class whose name equals `authn.session.service`. DI then awaits `resolve()`, which builds a `DynamoDBClient` from `authn.session.aws.config`, describes the table, creates it when it is missing and turns TTL on when it is off. See [Client and table provisioning](../02-client-and-table-provisioning.md).
- Each session is one item keyed by `SessionId`, the sha256 of the raw cookie id; the raw id never reaches DynamoDB. `Expiration` holds epoch seconds, the unit DynamoDB TTL reads.
- Every `GetItem` and `Scan` is strongly consistent, so a revocation on one instance is seen by the next read on any other.
- TTL deletion is eventual, so the store checks `Expiration` itself on every read: a session ends on time even while its item still exists, and also on DynamoDB Local.
- `touch` renews with a conditional `UpdateItem`, so a session deleted or turned `pending` between the read and the write is not brought back.

The item layout and every store operation are in [DynamoDB session store](../01-dynamodb-session-store.md).

## Variations

- **Client settings from a file.** `authn.session.aws.configPath` names a JSON file with a client config, read once on boot, for example a mounted secret. It is merged over `authn.session.aws.config`, and the file wins on a clash.
- **Capacity of a table the store creates.** `authn.session.aws.readCapacityUnits` and `writeCapacityUnits` (default `10` each) apply only at creation; the store never changes an existing table.
- **An on-demand table, retries or slow-call logging.** Subclass the store and override `createSessionTable` or `createClient`; see [Table hooks](../02-client-and-table-provisioning.md#table-hooks-custom-implementation) and [Client factory](../02-client-and-table-provisioning.md#client-factory-custom-implementation).
- **A large table.** `listBySubject`, `deleteBySubject`, `deleteByExternalKey` and `deleteByTenant` scan the whole table. Override `matching()`, and `deleteMatching()` for the last two, to query a secondary index instead; see [Subject lookup](../03-subject-lookup.md).
- **No table creation from the app.** Create the table with infrastructure code and give the role only the actions it uses: [Provision the session table with least-privilege IAM](02-provision-the-table-with-least-privilege-iam.md).

## Pitfalls

- **Forgetting `authn.session.service`.** The shipped default is `MemorySessionStore`, and the boot refuses it outside development and test. Importing the package does not select it.
- **Access keys in a config file on AWS.** Long-lived keys leak with the file. Leave `credentials` out and let the role sign.
- **One table for several environments.** `truncate()` empties the whole table, and a test run would sign out production users. Name a table per environment.
- **The same key in `config` and in the `configPath` file.** The file wins without a warning. Keep one source per key.
- **Large session data.** A DynamoDB item holds at most 400 KB, and `Data` keeps everything written with `SessionIssuer.set()`. Store ids, not documents.
- **Calling the store with a cookie id.** Items are keyed by the hash of the id, so `store.delete(rawId)` finds nothing. Revoke through `SessionIssuer`.

## See also

- [DynamoDB session store](../01-dynamodb-session-store.md)
- [Client and table provisioning](../02-client-and-table-provisioning.md)
- [Session stores](../../authn-session/04-session-stores.md)
- [Expiration strategies](../../authn-session/03-expiration-strategies.md)
- [Provision the session table with least-privilege IAM](02-provision-the-table-with-least-privilege-iam.md)
