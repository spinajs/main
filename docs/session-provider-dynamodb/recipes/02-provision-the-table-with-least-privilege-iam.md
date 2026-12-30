# Provision the session table with least-privilege IAM

By default the store creates its table and turns TTL on at boot, which needs `dynamodb:CreateTable` and `dynamodb:UpdateTimeToLive`. Create the table with infrastructure code instead, give the app role only the actions the store calls at run time, and make a missing table fail the boot with a clear message.

## When to use

- Production, where the app role must not create or change tables.
- The table needs settings the store does not set: on-demand billing, deletion protection, tags, backups.
- Every environment's table is declared in one template.

## What you need

- Packages: `@spinajs/session-provider-dynamodb`, `@spinajs/authn-session`, `@spinajs/di`, `@aws-sdk/client-dynamodb`.
- A CloudFormation stack (or any tool that creates DynamoDB tables and IAM policies) and the name of the role the app runs under.
- The store set up as in [Store sessions in DynamoDB](01-store-sessions-in-dynamodb.md).

## Steps

1. Declare the table with the key and TTL attribute the store uses, and a policy with the run-time actions only. The store needs `SessionId` (type `S`) as the hash key and TTL on `Expiration`; it does not use secondary indexes.

```yaml
Parameters:
  AppRoleName:
    Type: String

Resources:
  SessionTable:
    Type: AWS::DynamoDB::Table
    DeletionPolicy: Retain
    Properties:
      TableName: app_sessions_prod
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - AttributeName: SessionId
          AttributeType: S
      KeySchema:
        - AttributeName: SessionId
          KeyType: HASH
      TimeToLiveSpecification:
        AttributeName: Expiration
        Enabled: true

  SessionStoreAccess:
    Type: AWS::IAM::ManagedPolicy
    Properties:
      Roles:
        - !Ref AppRoleName
      PolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Effect: Allow
            Action:
              - dynamodb:GetItem
              - dynamodb:PutItem
              - dynamodb:UpdateItem
              - dynamodb:DeleteItem
              - dynamodb:Scan
              - dynamodb:DescribeTable
              - dynamodb:DescribeTimeToLive
            Resource: !GetAtt SessionTable.Arn
```

2. Subclass the store so it never tries to create the table. Without it, a missing table makes the store call `CreateTable`, and the boot fails with an `AccessDeniedException` on `CreateTable` instead of saying the table is missing.

```ts sample
import { DynamoDbSessionProvider } from '@spinajs/session-provider-dynamodb';
import { SessionProvider } from '@spinajs/authn-session';
import { Injectable } from '@spinajs/di';
import { DescribeTableCommand } from '@aws-sdk/client-dynamodb';

// Config: authn.session.service = 'ProvisionedDynamoSessionStore'
@Injectable(SessionProvider)
export class ProvisionedDynamoSessionStore extends DynamoDbSessionProvider {
  protected async checkSessionTable() {
    try {
      return await this.DynamoDb.send(new DescribeTableCommand({ TableName: this.Table }));
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'ResourceNotFoundException') {
        throw new Error(`Session table ${this.Table} does not exist: deploy the infrastructure stack before the app`);
      }
      throw err;
    }
  }
}
```

3. Select the subclass by its class name and name the same table as the template. Leave `credentials` out, so the role signs the requests.

```js
// config/authn.prod.js
export default {
  authn: {
    session: {
      service: 'ProvisionedDynamoSessionStore',
      aws: {
        table: 'app_sessions_prod',
        config: { region: 'eu-central-1' },
      },
    },
  },
};
```

4. Import the module that holds the subclass in the app entry, before anything resolves `SessionIssuer`. `@Injectable` registers the class when the module loads.

## How it works

On boot `resolve()` sends `DescribeTable` (through your `checkSessionTable`), then `DescribeTimeToLive`. TTL is `ENABLED`, so it writes nothing. After the boot each store call uses one or two actions:

| Action | Store calls that use it |
| --- | --- |
| `dynamodb:GetItem` | `restore`, `touch` |
| `dynamodb:PutItem` | `save` (issue, rotate, elevate) |
| `dynamodb:UpdateItem` | `touch` (a restore that renews, `SessionIssuer.set`) |
| `dynamodb:DeleteItem` | `delete`, `deleteBySubject`, `deleteByExternalKey`, `deleteByTenant`, `truncate` |
| `dynamodb:Scan` | `listBySubject`, `deleteBySubject`, `deleteByExternalKey`, `deleteByTenant`, `truncate` |
| `dynamodb:DescribeTable` | boot: the table check |
| `dynamodb:DescribeTimeToLive` | boot: the TTL check |

The store does not check the key schema of an existing table. See [Client and table provisioning](../02-client-and-table-provisioning.md) for the boot steps and [Subject lookup](../03-subject-lookup.md) for the scans.

## Variations

- **Without CloudFormation.** The AWS CLI does the same in three commands:

  ```sh
  aws dynamodb create-table --table-name app_sessions_prod \
    --attribute-definitions AttributeName=SessionId,AttributeType=S \
    --key-schema AttributeName=SessionId,KeyType=HASH \
    --billing-mode PAY_PER_REQUEST
  aws dynamodb wait table-exists --table-name app_sessions_prod
  aws dynamodb update-time-to-live --table-name app_sessions_prod \
    --time-to-live-specification Enabled=true,AttributeName=Expiration
  ```

- **No `DescribeTimeToLive`.** When the call fails, the store logs a warning and leaves TTL as it is. You can drop the action and accept one warning per boot.
- **Lookups through an index.** If you override `matching()` to query a secondary index ([Subject lookup](../03-subject-lookup.md)), declare the index in the template and allow `dynamodb:Query` on `!Sub '${SessionTable.Arn}/index/*'`.

## Pitfalls

- **A TTL attribute other than `Expiration`.** Expired items are then never deleted. Sessions still end on time, because the store checks `Expiration` on every read, but the table keeps growing.
- **A missing run-time action.** The boot only describes the table, so it passes; the first call that needs the action fails. Without `UpdateItem`, the first request that renews a session fails.
- **TTL off on the table.** The store then calls `UpdateTimeToLive`, which the role may not do, and the boot fails. Turn TTL on in the template.
- **Deleting the stack.** Without `DeletionPolicy: Retain` the table goes with it, and every user is signed out.
- **Different table names in the template and the config.** The subclass fails the boot naming the configured table; check both.

## See also

- [Client and table provisioning](../02-client-and-table-provisioning.md)
- [DynamoDB session store](../01-dynamodb-session-store.md)
- [Store sessions in DynamoDB](01-store-sessions-in-dynamodb.md)
- [Selecting the store](../01-dynamodb-session-store.md#selecting-the-store)
