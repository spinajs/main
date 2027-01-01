---
"@spinajs/queue-sqs-transport": patch
---

Hashes an SQS-refused deduplication id with the shared `sha256` helper instead of a local `createHash` call; the digest is unchanged.
