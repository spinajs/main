---
"@spinajs/authz-fs": major
---

The `fs_acl` migrations use the connection alias `authz-fs-acl`, as the model `FsAclRecord` does. An application that sets only `authz.fsAcl.connection` changes nothing: the package maps the alias to that connection, and an applied migration does not run again. A `db.Aliases['authz-fs-acl']` of your own wins over the key, for the model, the migrations and `OrmFileAclStore` alike. When it names a missing connection, the migrations are skipped with a warning.

Breaking: `OrmFileAclStore` takes no options, and `OrmFileAclStoreOptions` and `FS_ACL_CONNECTION_KEY` are removed. Replace `new OrmFileAclStore({ connection: 'files' })` with `authz: { fsAcl: { connection: 'files' } }` in the configuration and `await DI.resolve(FileAclStore)`.
