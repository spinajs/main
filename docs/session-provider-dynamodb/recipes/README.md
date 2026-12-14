# session-provider-dynamodb recipes

Task-first guides to keeping `@spinajs/authn-session` sessions in DynamoDB: setting up the store for development and production, and provisioning its table and IAM yourself.

| Recipe | Use it when |
| --- | --- |
| [Store sessions in DynamoDB](01-store-sessions-in-dynamodb.md) | Several instances on AWS must share sessions, with DynamoDB Local in development |
| [Provision the session table with least-privilege IAM](02-provision-the-table-with-least-privilege-iam.md) | The app role must not create tables; the table comes from infrastructure code |
