# email-verification-dynamodb recipes

Tasks specific to the DynamoDB store: setting it up against DynamoDB Local, and running it in production on a table your infrastructure code creates. For verifiers, lists and the CLI in general, see the [`@spinajs/email-verification` docs](../../email-verification/README.md).

| Recipe | Use it when |
| --- | --- |
| [Set up the DynamoDB store with DynamoDB Local](01-set-up-the-dynamodb-store.md) | You pick DynamoDB as the shared store and want to develop against it locally |
| [Run the store on a table you provision](02-run-on-a-provisioned-table.md) | Production tables come from infrastructure code and the app role gets only item access |
