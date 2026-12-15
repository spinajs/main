# authz-rbac recipes

Task-first guides to role-based access control with `@spinajs/authz-rbac`: designing roles, scoping them to orgs and groups, storing assignments, seeding the first ones and reporting who holds what. Checking permissions and changing access at run time are covered by the [authz recipes](../../authz/recipes/README.md).

| Recipe | Use it when |
| --- | --- |
| [Design a role hierarchy](01-design-a-role-hierarchy.md) | Roles share permissions, rank on one resource, or an org admin must manage everything below the org |
| [Scope roles to an org and grant them to groups](02-scope-roles-to-an-org-and-its-groups.md) | A multi-org app gives departments or squads access as a group, and no group may reach another org |
| [Keep role assignments in the database](03-keep-assignments-in-the-database.md) | Assignments must survive restarts, live in their own database, and reach every node |
| [Seed the roles new users, orgs and operators start with](04-seed-roles-for-users-orgs-and-operators.md) | A deployment needs its first admin, new users and orgs need starting roles, a service needs fixed rights |
| [Report who holds which role](05-report-who-holds-which-role.md) | An access review, an offboarding or a support case needs every role that reaches a user |
