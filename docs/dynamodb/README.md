# `@spinajs/dynamodb`

Creates the DynamoDB table a package keeps its items in, waits until it can be used and turns on item expiry. It also ships an in-memory DynamoDB client for tests. Install it when you write a store on DynamoDB yourself; a SpinaJS package that needs it brings it along.

## Install

```sh
npm install @spinajs/dynamodb @aws-sdk/client-dynamodb
```

## Features

| Feature | What it does |
| --- | --- |
| [Create a table](#create-a-table) | `DynamoDbTables.ensure()` creates a missing table and turns on its TTL |
| [Test without DynamoDB](#test-without-dynamodb) | `FakeDynamo` is a `DynamoDBClient` that keeps one table in memory |

## Quick start

Create the table when your store starts, then use the client as usual:

```ts sample
import { DynamoDBClient, PutItemCommand } from '@aws-sdk/client-dynamodb';
import { AsyncService, Autoinject } from '@spinajs/di';
import { DynamoDbTables } from '@spinajs/dynamodb';

export class CouponStore extends AsyncService {
  @Autoinject()
  protected Tables: DynamoDbTables;

  protected Client: DynamoDBClient;

  public async resolve(): Promise<void> {
    await super.resolve();
    this.Client = this.createClient();
    await this.Tables.ensure(this.Client, { name: 'coupons', key: 'Code', ttl: 'ExpiresAt' });
  }

  public async dispose(): Promise<void> {
    this.Client?.destroy();
  }

  public async add(code: string, validUntil: Date): Promise<void> {
    const seconds = Math.floor(validUntil.getTime() / 1000);
    await this.Client.send(new PutItemCommand({ TableName: 'coupons', Item: { Code: { S: code }, ExpiresAt: { N: String(seconds) } } }));
  }

  protected createClient(): DynamoDBClient {
    return new DynamoDBClient({ region: 'eu-central-1' });
  }
}
```

## Not in this package

- A DynamoDB client: your store creates it, configures it and closes it.
- Sort keys, indexes, tags, encryption and provisioned capacity. Create such a table with your infrastructure code and do not call `ensure()`.
- An ORM or a query builder for DynamoDB.

## Create a table

`ensure(client, table)` takes an `IDynamoDbTable`: the name of the table, its hash key and its TTL attribute. It logs to the logger `dynamodb`.

1. It looks the table up. A missing table is created with the key `key` (a string), no sort key and on-demand billing.
2. When the table is still being created, by this process or another one, it waits until the table is active: it looks every 2 to 10 seconds and fails after 120 seconds. A table in any other state is used at once; DynamoDB also serves a table that is being changed.
3. It turns on TTL on the attribute `ttl`, a number in epoch seconds.

Several processes may call it at the same time: the ones that come second accept the table and the TTL of the first.

| Situation | What happens |
| --- | --- |
| TTL is on for another attribute | A warning; the setting stays, so DynamoDB does not delete expired items |
| The role may not read the TTL setting | A warning; the setting stays |
| The role may not look up or create the table, or turn on TTL | `ensure()` rejects with the error of the AWS SDK |
| The table exists with another key | `ensure()` does not check it; reads and writes fail |

The role needs `dynamodb:DescribeTable`, `dynamodb:CreateTable`, `dynamodb:DescribeTimeToLive` and `dynamodb:UpdateTimeToLive`. Give your store a setting that skips the call, for teams that create tables themselves.

DynamoDB deletes an expired item up to a few days late, so check the time yourself when you read one.

## Test without DynamoDB

`FakeDynamo` of `@spinajs/dynamodb/testing` extends `DynamoDBClient` and sends nothing. Return it where your store creates its client:

```ts sample
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { PutItemCommand } from '@aws-sdk/client-dynamodb';
import { DynamoDbTables } from '@spinajs/dynamodb';
import { FakeDynamo } from '@spinajs/dynamodb/testing';

async function firstCoupon(client: DynamoDBClient): Promise<void> {
  await new DynamoDbTables().ensure(client, { name: 'coupons', key: 'Code', ttl: 'ExpiresAt' });
  await client.send(new PutItemCommand({ TableName: 'coupons', Item: { Code: { S: 'SPRING' } } }));
}

export async function test(): Promise<void> {
  const fake = new FakeDynamo('Code');
  await firstCoupon(fake);

  console.assert(fake.items.has('SPRING'));
  console.assert(fake.ttlAttribute === 'ExpiresAt');
}
```

It holds one table with one string hash key, given to the constructor. It does not look at the `TableName` of a command. The table does not exist at first: call `ensure()`, or set `tableExists` to `true`, before a command on items.

| Member | Use it to |
| --- | --- |
| `items` | Read or change the stored items, by key; the type of one is `Item` |
| `tableExists`, `tableStatus`, `ttlAttribute` | Set the state of the table before a start, or check it afterwards |
| `sent` | Read every command with its input, in order |
| `around` | Run code before or after a command: another writer, an error of AWS |
| `pageSize` | Set how many items a `Scan` reads per page, before the filter; 2 unless you change it |

What it knows, and where it differs from DynamoDB:

- **Commands:** `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Scan`, `CreateTable`, `DescribeTable`, `DeleteTable`, `DescribeTimeToLive` and `UpdateTimeToLive`. Any other one, such as `Query` or `BatchWriteItem`, throws.
- **Conditions and filters:** `=`, `<`, `<=`, `>`, `>=`, `AND`, `OR`, `NOT`, parentheses, `attribute_exists` and `attribute_not_exists`. An update expression has `SET` with a value placeholder and `REMOVE`. Anything else throws, such as `begins_with` or `<>`. Only strings (`S`) and numbers (`N`) are compared: a comparison of another type, such as `BOOL`, is false and does not throw.
- **Attribute names** in an expression must be `#placeholders`, because DynamoDB reserves many names.
- **A malformed request** throws the exported `ValidationException`; a failed condition throws `ConditionalCheckFailedException` of the AWS SDK.
- **Item size is not checked:** DynamoDB refuses an item over 400 KB, the fake accepts it.
- **TTL deletes nothing:** an expired item stays in `items`, as it can for days in DynamoDB.

## Related packages

- [`@spinajs/session-provider-dynamodb`](../session-provider-dynamodb/README.md): sessions in DynamoDB.
- [`@spinajs/email-verification-dynamodb`](../email-verification-dynamodb/README.md): verdicts and domain lists of email verification in DynamoDB.
