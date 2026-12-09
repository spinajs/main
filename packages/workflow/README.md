# @spinajs/workflow

Durable workflows on the application's own database. A workflow is a class whose `run(ctx)` is plain async
TypeScript; `ctx.step`, `ctx.sleep`, `ctx.waitForEvent` and `ctx.emit` are journaled, so `run` replays after every
wake-up or crash and continues where it stopped. See `docs/workflow/README.md`; the guarantees, `ctx.emit` and the
spans are in `docs/workflow/05-operations.md`.
