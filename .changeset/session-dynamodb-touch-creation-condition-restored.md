---
"@spinajs/session-provider-dynamodb": patch
---

`touch()` works again: its conditional `UpdateItemCommand` compares the stored `Creation` with the one it renewed from (`#cr = :cr`). A merge had dropped the comparison but kept the `:cr` value, so DynamoDB refused every touch with `ValidationException: Value provided in ExpressionAttributeValues unused in expressions`.
