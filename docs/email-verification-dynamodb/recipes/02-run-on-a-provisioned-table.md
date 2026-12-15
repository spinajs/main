# Run the store on a table you provision

In production, create the table with your infrastructure code and let the app only read and write items. Set `createTable: false`, give the app's role three item actions, and let the role sign the requests instead of keys in a config file.

## When to use

- Tables are managed by CloudFormation, CDK or Terraform, and the app role must not create or change them.
- A security review asks for least privilege on the email-verification table.
- You want to add retries, logging or request middleware to the DynamoDB client the store uses.

## What you need

- Packages: `@spinajs/email-verification`, `@spinajs/email-verification-dynamodb`
- The store set up as in [Set up the DynamoDB store with DynamoDB Local](01-set-up-the-dynamodb-store.md): the package imported and `emailVerification.store` set in `config/email-verification.js`.
- An IAM role the app runs under (ECS task role, EC2 instance profile, Lambda execution role).

## Steps

1. Define the table with the layout the store expects: string hash key `pk`, TTL on `ExpiresAt`. The store needs no sort key and no index. A CloudFormation version, with a policy that holds only the item actions:

```yaml
Resources:
  EmailVerificationTable:
    Type: AWS::DynamoDB::Table
    Properties:
      TableName: shop-email-verification
      BillingMode: PAY_PER_REQUEST
      AttributeDefinitions:
        - AttributeName: pk
          AttributeType: S
      KeySchema:
        - AttributeName: pk
          KeyType: HASH
      TimeToLiveSpecification:
        AttributeName: ExpiresAt
        Enabled: true

  EmailVerificationTableAccess:
    Type: AWS::IAM::ManagedPolicy
    Properties:
      PolicyDocument:
        Version: '2012-10-17'
        Statement:
          - Effect: Allow
            Action:
              - dynamodb:GetItem
              - dynamodb:PutItem
              - dynamodb:DeleteItem
            Resource: !GetAtt EmailVerificationTable.Arn
```

Attach `EmailVerificationTableAccess` to the app's role.

2. Turn table creation off in the production config file and name only the region. With no `credentials` key, the AWS SDK takes them from the role the process runs under.

```js
// config/email-verification.prod.js
export default {
  emailVerification: {
    dynamodb: {
      table: 'shop-email-verification',
      createTable: false,
      config: { region: 'eu-central-1' },
    },
  },
};
```

3. After the deploy, run a list command with the production environment (`APP_ENV=prod`), under a role that has the same policy. It reads the table, so a wrong table name, region or permission fails here with the AWS error instead of only in the app's log.

```sh
APP_ENV=prod npx spinajs email-verification:list --source admin
```

4. Keep the lists fresh: run `APP_ENV=prod npx spinajs email-verification:sync` from cron, or schedule it in the app; see [Scheduled sync](../../email-verification/04-domain-lists-and-sync.md#scheduled-sync).

## How it works

- With `createTable: false`, `resolve()` only builds the client. It sends no `DescribeTable`, `CreateTable` or `UpdateTimeToLive`, so the role needs no table-management action.
- Every store call is a `GetItem`, `PutItem` (some with a condition expression) or `DeleteItem` on that one table. The store never scans or queries, so `dynamodb:Scan` and `dynamodb:Query` stay out of the policy.
- `emailVerification.dynamodb.config` goes to `new DynamoDBClient(config)` unchanged. Without `credentials`, the SDK's default provider chain finds them: environment variables, the shared config file, web identity, the container or the instance role.
- With `createTable: false` the app does not fail at boot when the table is unreachable. `ListVerifier` logs `Cannot load the email domain lists` and answers `unknown` until a refresh succeeds, and a failed verdict read or write is logged and skipped. Addresses are then checked without the lists and without the shared verdict cache.

Details: [Table provisioning](../01-dynamodb-store.md#table-provisioning) and [Important behaviour](../01-dynamodb-store.md#important-behaviour).

## Variations

- **Let the store create the table once.** Keep `createTable: true` and add `dynamodb:DescribeTable`, `dynamodb:CreateTable`, `dynamodb:DescribeTimeToLive` and `dynamodb:UpdateTimeToLive` to the policy. Concurrent first boots are safe: an instance that loses the `CreateTable` race waits for the table.
- **SDK retries.** Plain client options need no code: `config: { region: 'eu-central-1', maxAttempts: 5 }`.
- **Middleware on the client.** Subclass the store and override `createClient(cfg)`, for example to log slow calls:

```ts sample
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import type { DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import { DynamoDbEmailVerificationStore } from '@spinajs/email-verification-dynamodb';

// Config: emailVerification.store = 'MeteredDynamoDbEmailVerificationStore'
@Injectable(EmailVerificationStore)
export class MeteredDynamoDbEmailVerificationStore extends DynamoDbEmailVerificationStore {
  protected createClient(cfg: DynamoDBClientConfig): DynamoDBClient {
    const client = super.createClient(cfg);

    client.middlewareStack.add(
      (next, context) => async (args) => {
        const started = Date.now();
        const result = await next(args);
        const took = Date.now() - started;
        if (took > 200) {
          this.Log.warn(`Slow DynamoDB ${String(context.commandName)} on ${this.Options.table}: ${took} ms`);
        }
        return result;
      },
      { step: 'initialize', name: 'slowEmailVerificationCallLog' },
    );

    return client;
  }
}
```

Import the module that declares the subclass from `config/email-verification.js`, next to the store package, so the CLI process registers it too.

## Pitfalls

- **`createTable: true` left on with the narrow policy.** The first call, `DescribeTable`, is denied and the store fails to resolve. Set `createTable: false` whenever the role has only the item actions.
- **TTL on another attribute.** The store ignores expired verdicts on read, but DynamoDB never deletes them, so the table keeps growing. With `createTable: true` the store logs `expires items by <attribute>, not ExpiresAt` and leaves the table as it is. TTL must be on `ExpiresAt`.
- **A key other than `pk`.** Every call names `pk` as the key, so a table with another hash key, or with a sort key, fails each read and write with a validation error.
- **Access keys in a config file.** On AWS, leave `credentials` out and let the role sign. A key in `config/email-verification.prod.js` ends up in version control and in every image built from it.
- **Items deleted by hand.** Deleting a chunk item (`C#...`) damages its list: the app skips that source and `block` or `unlist` on it throws. Run `email-verification:sync` for a synced source, or delete the manifest item the error names; see [Damaged-source error](../01-dynamodb-store.md#damaged-source-error).

## See also

- [DynamoDB store](../01-dynamodb-store.md)
- [Set up the DynamoDB store with DynamoDB Local](01-set-up-the-dynamodb-store.md)
- [CLI](../../email-verification/05-cli.md)
- [Custom verifiers and stores](../../email-verification/07-custom-verifiers-and-stores.md#custom-emailverificationstore)
