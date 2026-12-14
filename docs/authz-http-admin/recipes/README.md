# authz-http-admin recipes

Task-first guides to the admin routes of `@spinajs/authz-http-admin`: serving and protecting them, building a members screen on them, reviewing who has access, and documenting them for a frontend.

| Recipe | Use it when |
| --- | --- |
| [Serve the admin API and decide who may use it](01-serve-the-admin-api.md) | Admins and project owners must manage roles over HTTP, each only where they are allowed |
| [Manage project members from an admin screen](02-manage-members-from-an-admin-screen.md) | A settings page lists members, offers only the roles the admin may grant, and grants, extends and revokes them |
| [Review who can access a resource](03-review-who-has-access.md) | An access review, an offboarding or a "Who has access" panel needs holders, a user's roles and open share links |
| [Publish the admin routes in your OpenAPI document](04-document-the-admin-api.md) | A frontend is built or a client generated from `/docs/swagger.json`, or your model adds command kinds |
