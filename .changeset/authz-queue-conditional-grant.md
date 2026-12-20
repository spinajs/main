---
"@spinajs/authz-queue": patch
---

`@Job({ access })` runs a job only on an unconditional allow. Before, a job without a `resource` id also ran on a conditional one, so a role held in one organisation, a grant limited to owned rows or a token limited to one resource started the job for every record. Such a job is now refused with `access_denied` and marked `dead` without a retry, jobs already in the queue included. Before upgrading, review the jobs that have `access` and no `resource`: name the record or scope (`resource: (job) => ({ type, id })`), or, for a job that works on everything, use `resource: () => GLOBAL` and grant the role at `$global`. `JobAccessDenied` says `(conditional)` when that is the cause.
