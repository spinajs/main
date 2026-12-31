---
"@spinajs/teams": patch
---

`deleteGroup` deletes a group and its invitations in one transaction. Before, a delete that failed at the group itself left the group in place without its invitations, so links already sent out stopped working. An override of the protected `beforeDelete()` of `DefaultGroupService` now runs inside that transaction, still as the principal of the request: a failure there keeps everything, and work outside the database belongs in `driver.Transactions.afterCommit()`.
