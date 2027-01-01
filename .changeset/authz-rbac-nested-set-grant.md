---
"@spinajs/authz-rbac": patch
---

`DefaultAdminGuard` checks a grant into a nested set against the roles of every set above it, not only of the set itself, and checks nesting one set into another the same way. Before, an actor that could manage a group nested in another group could add itself or others to it, or link or renew a membership there, and so give a role of the outer group that it does not hold: a `team.admin` could give itself a `$global` role an outer group held. The refusal is `escalation`, as for a direct grant.

Adding someone to a nested group now needs what adding to the groups above it needs; an administrator that is no member of them may have to cover their roles or hold their ladder rank. Removing a member, self-lockout and denies held by a set look through the nesting too. Domains without a `MembershipStore` are not affected.
