---
'@spinajs/fs': minor
---

`FsMiddleware.failed(ctx, error, phase)`: runs for every enabled middleware when a file action is refused (`'before'`), its IO fails (`'action'`) or a hook fails after the IO was done (`'after'`).
