# Export and deletion of a tenant

## Export

```ts
import { TenantExportStore } from '@spinajs/tenancy';

// once, where the application registers its services: where exports are written
container.register(MyExportStore).as(TenantExportStore);

const report = await lifecycle.export('acme', { fs: 'exports', path: 'acme-2026-11-30' });
```

An active or suspended tenant is exported into `<path>/` of the file provider `fs`:

| File | Content |
|---|---|
| `models/<ModelClass>.jsonl` | one line per row of the tenant, soft-deleted and archived rows included, `JSON.stringify(row.dehydrate())`, in primary-key order |
| what a data part writes | each data part registered by a bridge writes its own files (its bridge's page says which) |
| `manifest.json` | written last: `format`, `at`, the tenant record (settings included), `models` with their row counts, `parts` |

A folder without `manifest.json` is an export that did not finish; `export()` refuses it like a finished one: remove
it or export to another path. An export never overwrites a folder that holds one. The export runs inside the tenant's scope, so a tenant file provider (an `fsTenant` entry of `fs.providers`) keeps
it under the tenant's prefix. Suspend the tenant first for a consistent copy; rows written during the export of an
active tenant may or may not be in it.

`export()` refuses:

- a target whose `fs` is empty, or whose `path` is absolute, holds `\`, `.`, `..` or an empty segment (one spelling
  per folder);
- a tenant that is not `active` or `suspended`, also when a deletion claimed it between the first read and the lease;
- an application that registered no `TenantExportStore`.

The models are the tenant models of the running application, read from the ORM's model descriptors; a shared model
that points at a tenant model is not exported. `tenantDataPlan(orm)` answers that list, the order a deletion removes
the row-mode models in, and the shared models that point at a tenant model.

### Services and extension points

| Service | Token | Default | How to replace or extend |
| --- | --- | --- | --- |
| Export store | `TenantExportStore` (`@spinajs/tenancy`) | none: `export()` refuses without one | Register a class with `open(target)` that answers a `TenantExportWriter` and refuses a target that holds an export. |
| Data parts | `TenantDataPart` (`@spinajs/tenancy`), every registered one, by `order` | none | Register a subclass: `export()` writes what the part keeps of the tenant and answers how many items; `purge()` and `sweep()` serve the deletion. |
| System scope | `TenantSystemScope` (`@spinajs/tenancy-orm`) | `AmbientTenantSystemScope`: runs the export as it is | Register a subclass whose `run(fn)` gives the export the rights of a system task. |
