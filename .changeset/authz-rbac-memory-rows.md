---
"@spinajs/authz-rbac": patch
---

The in-memory admin stores (`MemoryAdminAssignmentStore`, `MemoryLinkStore`, `MemoryRuleStore`) keep only the changed rows for the rollback of a batch. Changing or removing a row, and writing a rule, no longer copies all rows of the store; a grant still searches all rows for an earlier one. What the stores answer, the order of a listing and the cursors stay the same.
