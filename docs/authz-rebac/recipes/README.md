# authz-rebac recipes

Task-first guides to relationship-based access with `@spinajs/authz-rebac`: sharing objects with people and groups, inheriting access through folders, teams inside an organization, listing what a user can open, and seeing who has access and why.

| Recipe | Use it when |
| --- | --- |
| [Share documents with people and groups](01-share-documents-with-people-and-groups.md) | Owners share single objects with users or groups as viewer or editor, as in Google Docs |
| [Inherit access from a parent folder](02-inherit-access-from-a-parent-folder.md) | Access given on a folder must reach every document and subfolder inside it |
| [Model teams inside an organization](03-model-teams-inside-an-organization.md) | Teams nest, team leads and org admins manage membership, and one person must be blocked from a project |
| [List the documents a user can open](04-list-the-documents-a-user-can-open.md) | A list or search over a table must return only the rows the user's tuples reach |
| [See who has access to an object and why](05-see-who-has-access-and-why.md) | A share dialog, an access review or support needs the holders of a permission and the tuples behind them |
