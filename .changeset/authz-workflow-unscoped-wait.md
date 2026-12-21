---
"@spinajs/authz-workflow": patch
---

A permissioned `waitForEvent` without a `resource.id` passes only an unconditional allow. Before, a conditional allow passed too, so a role held in one organisation, or a grant limited to owned rows, approved every instance. An application that relied on it sees those signals rejected: name the instance with `resource: { type, id }`, or grant the role at `$global`.
