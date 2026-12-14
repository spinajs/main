# authz-abac recipes

Task-first guides to attribute-based policies: rules on top of roles, conditions on the caller, the row, the request and org settings, policies changed at run time, and tests that explain which policy decided.

| Recipe | Use it when |
| --- | --- |
| [Add an attribute rule on top of roles](01-add-an-attribute-rule-on-top-of-roles.md) | An action needs MFA, a principal type or a department on top of the role that grants it |
| [Decide on user and row attributes](02-decide-on-user-and-row-attributes.md) | Access follows the record's owner or status, or a fact about the caller |
| [Limit access by time, network and organisation settings](03-limit-access-by-time-network-and-settings.md) | An action is allowed only from some networks or hours, or an org admin switches access for their org |
| [Change policies at run time](04-change-policies-at-run-time.md) | Admins add, preview, expire and remove rules from a screen, without a deploy |
| [Test policies and explain their decisions](05-test-and-explain-policies.md) | A policy needs a test, or a denial needs the policy that caused it |
