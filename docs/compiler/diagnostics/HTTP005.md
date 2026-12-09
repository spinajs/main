# HTTP005

**Whole-body argument named like a body property.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A whole-body `@Body() x: T` or `@AsModel() x: T` where `T` has a property `x`: a body carrying `x` binds `body.x` instead of the whole body.

## Why it matters

A single `@Body()` receives the whole body unless the body has a field with the parameter's name; then it receives that field. With `create(@Body() comment: NewComment)`, a body `{ "comment": "Nice", "author": "Ada" }` binds `body.comment`, the string `"Nice"`, instead of the comment. See [Route arguments](../../http/04-route-arguments.md).

## Example

```ts sample
// src/controllers/comments.ts
import { BaseController, BasePath, Body, Ok, Post, Public } from '@spinajs/http';

export class NewComment {
  public comment: string;
  public author: string;
}

@BasePath('comments')
@Public('demo API')
export class CommentsController extends BaseController {
  @Post()
  public create(@Body() comment: NewComment) {
    return new Ok(comment);
  }
}
```

## Fix

Rename the parameter to a name the type does not have:

```ts sample
// src/controllers/comments.ts
import { BaseController, BasePath, Body, Ok, Post, Public } from '@spinajs/http';

export class NewComment {
  public comment: string;
  public author: string;
}

@BasePath('comments')
@Public('demo API')
export class CommentsController extends BaseController {
  @Post()
  public create(@Body() input: NewComment) {
    return new Ok(input);
  }
}
```

## Output

```text
warning HTTP005  src/controllers/comments.ts:11:3  CommentsController.create binds @Body() comment to the whole body, but NewComment has a property 'comment': a body carrying it binds body.comment instead. Rename the parameter.
```

## Related

- [Route arguments](../../http/04-route-arguments.md): `@Body` and `@BodyField`.
- [All diagnostic codes](README.md).
