---
"@spinajs/audit": patch
"@spinajs/audit-orm": patch
"@spinajs/teams": patch
---

A secret that cannot be loaded is refused in `audit.hashKey.secret`, `audit.seal.keys[].secret`, `audit.queue.signing.secret`, `audit.queue.verify.keys` and `teams.invitations.secret`. When the value is still a reference such as `aws-secrets://prod/seal-key`, because no imported package registers its protocol, the boot stops with an `InvalidConfiguration` that names the key. A secret that itself begins like `name://` is refused too.

When one of these keys changes, values made with an earlier key do not verify any more. Give a new seal key a new `id`; seals made with an earlier key that is not listed are reported as not verifiable, and `verifyTable()` takes keys directly for a one-off check. Let signed batches in flight be consumed before the change. Send open invitations again. Values hashed with an earlier `audit.hashKey.secret` do not match new ones, so on a trail that hashes `dataSubject`, reading or erasing a person's events does not find the events written before the change.
