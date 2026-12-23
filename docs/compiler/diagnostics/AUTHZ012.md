# AUTHZ012

**Access resource registered twice.** Severity: error. Reported by: `spinajs build`.

## What it finds

A class registered twice as an access resource (`@AccessResource`, `registerAccessResource`) with different options. Registrations in different packages are not compared, and neither are registrations whose options the build cannot read in full; those get a `CMP001` note that says so.

- **Read:** a literal, a `const`, `satisfies`, `as` and `Object.freeze`.
- **Not read:** a call, a `let` or `var` at any depth, a class, a `declare const`, a spread or a computed key the build cannot follow.

Every registration in the package's source is compared, also one in a branch or a function that does not run at start.

## Why it matters

`@spinajs/authz-orm` refuses the second registration when the application starts (`AuthzConfigError`), so the app does not boot. `spinajs build` reports it first and exits with `1`. See [Declaring access resources](../../authz-orm/04-access-resources.md#registeraccessresourcemodel-type-opts).

## Example

```ts sample
// src/projects.ts
import { AccessResource, registerAccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('projects')
@AccessResource('project')
export class Project extends ModelBase<Project> {
  @Primary()
  public Id: number;
}

registerAccessResource(Project, 'workspace');
```

## Fix

Keep one registration. `registerAccessResource()` is for a model class your package does not own; a class of your own takes the decorator:

```ts sample
// src/projects.ts
import { AccessResource } from '@spinajs/authz-orm';
import { Model, ModelBase, Primary } from '@spinajs/orm';

@Model('projects')
@AccessResource('project')
export class Project extends ModelBase<Project> {
  @Primary()
  public Id: number;
}
```

## Output

```text
error AUTHZ012 src/projects.ts:11 Project is already registered as resource 'project' with other options; authz-orm refuses the second registration when the application starts
```

## Related

- [Declaring access resources](../../authz-orm/04-access-resources.md).
- [All diagnostic codes](README.md).
