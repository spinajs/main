# `@spinajs/session-provider-dynamodb`

A session store for `@spinajs/authn-session` that keeps one DynamoDB item per session, through the AWS SDK v3 client. It can create the table and turn on its TTL at boot. Every read is strongly consistent, so a logout on one instance counts on all of them.

## Install

```sh
npm install @spinajs/session-provider-dynamodb
```

## Features

| Feature | What it does |
| --- | --- |
| [DynamoDB session store](01-dynamodb-session-store.md) | Select and configure `DynamoDbSessionProvider`; its item layout and every store operation |
| [Client and table provisioning](02-client-and-table-provisioning.md) | Let the store create its table, or create it yourself; change the `DynamoDBClient` |
| [Subject lookup](03-subject-lookup.md) | How a user's sessions are found with a `Scan`; write an index `Query` for a large table |
| [Recipes](recipes/README.md) | Develop against DynamoDB Local; provision the table with least-privilege IAM |

## Quick start

Select the store and name the table in your configuration:

```ts
authn: {
  session: {
    service: 'DynamoDbSessionProvider',
    aws: {
      table: 'app_sessions',
      config: { region: 'eu-central-1' },
    },
  },
}
```

Import the package once so its `@Injectable` registers the store, then use sessions through `SessionIssuer`:

```ts sample
import '@spinajs/session-provider-dynamodb';
import { DI } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';

// Sign a user out on every device, including sessions where they impersonate someone.
export async function signOutEverywhere(userUuid: string): Promise<number> {
  const issuer = await DI.resolve(SessionIssuer);
  return issuer.revokeAll({ type: 'user', id: userUuid }, { includeImpersonations: true });
}
```

## Not in this package

Session ids, rotation, expiration times and cookies: `SessionIssuer` and the expiration strategy in [`@spinajs/authn-session`](../authn-session/README.md) decide them. Secondary indexes: the store creates none and uses none.

## Related packages

- [`@spinajs/authn-session`](../authn-session/README.md): session ids, states, expiration strategies and the `authn.session.*` keys this store shares.
- [`@spinajs/authn`](../authn/README.md): the `SessionIssuer` contract the issuer implements on top of this store.
- [`@spinajs/session-provider-db`](../session-provider-db/README.md) and [`@spinajs/session-provider-redis`](../session-provider-redis/README.md): the other shipped `SessionProvider` stores (SQL and Redis).
- [`@spinajs/configuration`](../configuration/08-config-selected-services.md): `@AutoinjectService`, which selects the store by name from `authn.session.service`.
- [`@spinajs/dynamodb`](../dynamodb/README.md): creates the table; its `FakeDynamo` tests a subclass without AWS.
- [`@spinajs/di`](../di/04-lifetimes.md): the singleton lifetime the store gets from `@Injectable`.
