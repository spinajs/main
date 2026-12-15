# authz-workflow recipes

Task-first guides to permissioned workflow signals: who may approve a step, four-eyes approvals, and checking the signer as they are when the signal is consumed.

| Recipe | Use it when |
| --- | --- |
| [Let only a role approve a workflow step](01-let-only-a-role-approve-a-step.md) | A workflow waits for an approval that only holders of a permission may give |
| [Require a second person to approve](02-require-a-second-person-to-approve.md) | The requester must not approve their own request, or two different approvers are needed |
| [Check the signer again when the signal is consumed](03-check-the-signer-when-the-signal-is-consumed.md) | A signer may be deactivated or change attributes before the wait consumes the signal |
