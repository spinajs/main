# Provision the session table with least-privilege IAM

By default the store creates its table and turns TTL on at boot, which needs `dynamodb:CreateTable` and `dynamodb:UpdateTimeToLive`. Create the table with infrastructure code instead, set `createTable: false`, and give the app role only the actions the store calls at run time.

## When to use

- Production, where the app role must not create or change tables.
- The table needs settings the store does not set: provisioned capacity, deletion protection, tags, encryption, backups.
- Every environment's table is declared in one template.

## What you need

- Package: `@spinajs/session-provider-dynamodb`.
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
            Resource: !GetAtt SessionTable.Arn
```

2. Turn table creation off in the production config file and name the same table as the template. Leave `credentials` out, so the role signs the requests.

```js
// config/authn.prod.js
export default {
  authn: {
    session: {
      service: 'DynamoDbSessionProvider',
      aws: {
        table: 'app_sessions_prod',
        createTable: false,
        config: { region: 'eu-central-1' },
      },
    },
  },
};
```

3. Deploy the stack before the app. The store does not look for the table at boot: with a missing table the app starts, and the first request with a session, or the first sign-in, fails with a `ResourceNotFoundException`. Sign in once after the first deploy to check the table name and the role.

## How it works

With `createTable: false`, `resolve()` only builds the client and sends nothing. After the boot each store call uses one or two actions:

| Action | Store calls that use it |
| --- | --- |
| `dynamodb:GetItem` | `restore`, `touch` |
| `dynamodb:PutItem` | `save` (issue, rotate, elevate, reissue) |
| `dynamodb:UpdateItem` | `touch` (a restore that renews, `SessionIssuer.set`) |
| `dynamodb:DeleteItem` | `delete`, `deleteBySubject`, `deleteByExternalKey`, `deleteByTenant`, `truncate` |
| `dynamodb:Scan` | `listBySubject`, `deleteBySubject`, `deleteByExternalKey`, `deleteByTenant`, `truncate` |

See [Client and table provisioning](../02-client-and-table-provisioning.md) for the boot steps and [Subject lookup](../03-subject-lookup.md) for the scans.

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

- **Let the store create the table.** Leave `createTable` at `true` and add `dynamodb:DescribeTable`, `dynamodb:CreateTable`, `dynamodb:DescribeTimeToLive` and `dynamodb:UpdateTimeToLive` to the policy. Several instances may boot at the same time.
- **Lookups through an index.** If you override `matching()` to query a secondary index ([Subject lookup](../03-subject-lookup.md)), declare the index in the template and allow `dynamodb:Query` on `!Sub '${SessionTable.Arn}/index/*'`.

## Pitfalls

- **A TTL attribute other than `Expiration`.** Expired items are then never deleted. Sessions still end on time, because the store checks `Expiration` on every read, but the table keeps growing.
- **`createTable: true` left on with the narrow policy.** The first call at boot, `DescribeTable`, is denied and the store fails to resolve.
- **A missing run-time action.** The boot passes; the first call that needs the action fails. Without `UpdateItem`, the first request that renews a session fails.
- **TTL off on the table.** Nothing reports it, and expired items are never deleted. Turn TTL on in the template.
- **Deleting the stack.** Without `DeletionPolicy: Retain` the table goes with it, and every user is signed out.
- **Different table names in the template and the config.** The policy covers the table of the template only, so every session call fails with an `AccessDeniedException`; check both.

## See also

- [Client and table provisioning](../02-client-and-table-provisioning.md)
- [DynamoDB session store](../01-dynamodb-session-store.md)
- [Store sessions in DynamoDB](01-store-sessions-in-dynamodb.md)
- [`@spinajs/dynamodb`](../../dynamodb/README.md): what the store does when it creates the table
