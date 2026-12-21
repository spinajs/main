# `@spinajs/audit-fs`

`FsAuditMiddleware`: one event of the audit trail (`@spinajs/audit`) per target of a file action of a `@spinajs/fs`
provider listed in `audit.fs.providers`. Neither `@spinajs/fs` nor `@spinajs/audit` depends on this package.

- `import '@spinajs/audit-fs'` registers the middleware (order 900) and the schema of `audit.fs`.
- `audit.fs.trail` (default `default`) is the trail of every listed provider; `audit.fs.providers.<name>.trail`
  overrides it for one provider.
- `audit.fs.providers.<name>.access` lists the accesses recorded, out of `read`, `stat`, `list`, `write`, `delete`,
  `share`; default `['read', 'share']`.
- Event: `kind` `data` (write or delete), `action` (share) or `read`; `action` `fs.<action>`; `subject`
  `{ type: 'fs', id: '<provider>:<path>' }` (the sha256 hex of a key over 255 characters); its path part is the hash
  of the path on a trail that hashes `data.path`, and there is no subject (`data.subjectOmitted: true`) on one that
  masks or omits it; `data` `{ fs, path, role, access, subjectOmitted?, ms?, error? }`.
- `fsAuditSubject(provider, path)` returns the subject the events of one file are stored under, for
  `audit().trail(name).of()`.
- Outcome `ok` once the action was done (with `data.error` when a later hook failed), `denied` for a `Forbidden`
  refusal, else `failed`.
- On a `reject` trail an `ok` event that cannot be written fails the action; a `denied` or `failed` event that cannot
  be written is dropped, the caller gets the action's own error, and the audit error is logged at `warn`. A `continue`
  trail buffers the event.
- Docs: [File actions](../../docs/audit-fs/01-file-actions.md).
