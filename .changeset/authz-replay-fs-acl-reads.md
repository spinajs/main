---
"@spinajs/authz": minor
"@spinajs/authz-fs": minor
"@spinajs/authz-replay": minor
---

`@spinajs/authz-replay/fs` registers `FsAclRowContributor`: decision replay reads `fs_acl` rows at the decision's instant from the `authz-state` trail, a row on a directory or the root covering what is under it, so a file decision an ACL row allowed replays `faithful` (with `on` in the grant, or made before a later move of a path that has ACL rows: `unreplayable`). `@spinajs/authz`: the frozen `ChangeKind` gains `'acl'` (API snapshot regenerated); an exhaustive `switch` over it needs a case. `@spinajs/authz-fs` exports `aclPathChain`, `aclPathHash` and `subjectOfKey`.
