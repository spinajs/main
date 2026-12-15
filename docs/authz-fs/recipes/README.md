# authz-fs recipes

Task-first guides to `@spinajs/authz-fs`: per-user folders checked on every file action, owners and time-limited shares in the file ACL, and upload and download routes checked by file path.

| Recipe | Use it when |
| --- | --- |
| [Give every user a private folder](01-private-folder-per-user.md) | Many users keep files in one filesystem and each may touch only their own |
| [Share a folder with a user or a team for a set time](02-share-a-folder.md) | The creator of a folder decides who else may read or write it, and until when |
| [Check upload and download routes by file path](03-check-file-routes.md) | API routes store and serve files, and a refused caller must get 403 before any IO |
