# AUTHZ005

**Permission not in the catalogue.** Severity: warning. Reported by: `spinajs doctor --config`.

## What it finds

A permission an entry point of the app checks that is neither in `authz.permissions` nor one of the `read`, `create`, `update` and `delete` permissions of an access resource. Only a permission whose resource type the catalogue knows is judged: a permission an adapter registers at run time has a type the build cannot see.

## Why it matters

A permission nobody declares is usually a typo, or a permission that was never added to the catalogue. At run time the check throws `UnknownPermission`, so the route answers 500 on every request. See [Permissions](../../authz/02-permissions.md).

## Example

```ts sample
// src/controllers/reports.ts
import { Access } from '@spinajs/authz-http';
import { AccessResource } from '@spinajs/authz-orm';
import { BaseController, BasePath, Get, Ok } from '@spinajs/http';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('reports')
@AccessResource('report')
export class Report extends ModelBase<Report> {
  @Primary()
  public Id: number;
}

@BasePath('reports')
export class ReportsController extends BaseController {
  @Get('export')
  @Access('report:export')
  public async export() {
    return new Ok();
  }
}
```

## Fix

Declare the permission in the configuration, with the resource types it is checked on:

```ts sample
// src/config/reports.ts
export default {
  authz: {
    permissions: {
      'report:export': { types: ['report'] },
    },
  },
};
```

When the name is a typo, correct it on the route instead.

## Output

```text
warning AUTHZ005 src/controllers/reports.ts:15:3  route GET /reports/export checks report:export, which is neither in authz.permissions nor one of the read|create|update|delete permissions of an access resource.
```

## Related

- [AUTHZ007](AUTHZ007.md): a resource extractor whose type the permission is not checked on.
- [All diagnostic codes](README.md).
