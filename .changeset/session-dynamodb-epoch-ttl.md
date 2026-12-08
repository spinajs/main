---
"@spinajs/session-provider-dynamodb": patch
---

`save()` and `touch()` write an `Expiration` that is not after now as the current time instead of verbatim. DynamoDB's TTL ignores a value more than five years in the past, so an item saved with the epoch (what the session base class stores for an unreadable instant) was never deleted, and an invalid `DateTime` was sent as `N: "NaN"`. Such an item still reads as expired.
