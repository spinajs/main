# AUTHZ007

**Resource extractor that does not fit the permission.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

An entry point whose resource extractor yields a type its permissions are not checked on, or whose `fromModel` names a model that is no access resource. A permission is checked on its own type (`document:read` on `document`) unless `authz.permissions.<name>.types` lists others. Doctor sees that list only with `--config`; without it, an extractor of a listed type is reported although it is right.

## Why it matters

The route never reaches a decision: `Folder` is no access resource, so no resource adapter gives it a ref and every request fails with `AuthzConfigError` (500). An extractor whose type is not among the permission's `types` fails the same way, since a check on another type throws. See [Single-object checks](../../authz-orm/05-single-object-checks.md).

## Example

```ts sample
// src/controllers/documents.ts
import { Access, fromModel } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('documents')
@AccessResource('document')
export class Document extends ModelBase<Document> {
  @Primary()
  public Id: number;
}

@Model('folders')
export class Folder extends ModelBase<Folder> {
  @Primary()
  public Id: number;
}

@BasePath('documents')
export class DocumentsController extends BaseController {
  @Get('in/:folder')
  @Access('document:read', { resource: fromModel(Folder, 'folder') })
  public async inFolder(@Param() folder: number) {
    return new Ok({ folder });
  }
}
```

## Fix

Name the resource the permission is about:

```ts sample
// src/controllers/documents.ts
import { Access, fromModel } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok, Param } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('documents')
@AccessResource('document')
export class Document extends ModelBase<Document> {
  @Primary()
  public Id: number;
}

@Model('folders')
export class Folder extends ModelBase<Folder> {
  @Primary()
  public Id: number;
}

@BasePath('documents')
export class DocumentsController extends BaseController {
  @Get(':document')
  @Access('document:read', { resource: fromModel(Document, 'document') })
  public async get(@Param() document: number) {
    return new Ok({ document });
  }
}
```

When the route is about the folder, make `Folder` an `@AccessResource('folder')` and check a folder permission.

## Output

```text
warning AUTHZ007 src/controllers/documents.ts:21:3  route GET /documents/in/:folder: fromModel(Folder) names a model that is no @AccessResource.
```

## Related

- [AUTHZ005](AUTHZ005.md): a permission not in the catalogue.
- [ORM001](ORM001.md): a model loaded by `@FromModel` that is no access resource.
- [All diagnostic codes](README.md).
