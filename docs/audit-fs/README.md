# `@spinajs/audit-fs`

Records the file actions of `@spinajs/fs` providers in the [audit trail](../audit/README.md): who read, wrote, deleted
or shared which file of which provider, and with which outcome. `@spinajs/fs` and `@spinajs/audit` know nothing of
each other; this package is the only one that imports both.

## Install

```sh
npm install @spinajs/audit-fs
```

One import registers `FsAuditMiddleware`, an `FsMiddleware` of order 900, and the schema of `audit.fs`:

```ts
import '@spinajs/audit-fs';
```

Nothing is recorded until `audit.fs.providers` lists a provider.

## Pages

| Page | What it covers |
| --- | --- |
| [File actions](01-file-actions.md) | What is recorded and when, the configuration, the event, the outcomes, the failure mode of each trail, personal paths, the limits. |

Task-first guides: [Recipes](recipes/README.md).

## Related

- [`@spinajs/fs` middlewares](../fs/07-middlewares.md): the hook the audit runs in.
- [`@spinajs/audit`](../audit/README.md): trails, stores, masking and reading the trail.
