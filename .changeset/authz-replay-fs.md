---
"@spinajs/authz-replay": minor
---

`@spinajs/authz-replay/fs`: file ACL rows (`fs_acl`) are recorded on the `authz-state` trail, with migrations for the trail table and `history_coverage` beside `fs_acl`. No row part: file decisions are not replayed from it. `@spinajs/authz-fs` is an optional peer. Upgrade step for an application that adds the import: run `npx spinajs migrate-up` before the first boot; without the trail table on the connection of `fs_acl` every file ACL write fails.
