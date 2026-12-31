# System tasks

`@SystemTask(reason)` states on a class that its work runs as `SYSTEM`, with every authorization check allowed, and why. Put it on a schedule, a CLI command, a queue job or an event class whose work belongs to no user, so a reviewer sees which code runs unchecked.

It only records the reason. It grants no rights and changes nothing about how the class runs.

## How it works

1. `@SystemTask(reason)` stores the reason on the class. An empty reason, or one that is not a string, throws `TypeError('@SystemTask needs a reason')` when the class is defined.
2. `spinajs build` writes the reason into the manifest, as `system` of the entry point. It reads the decorator's argument from the source, so write a string literal, not a variable.
3. `spinajs doctor` warns about an entry point of the app that needs a reason and has none: [AUTHZ004](../compiler/diagnostics/AUTHZ004.md) for a queue handler, [AUTHZ009](../compiler/diagnostics/AUTHZ009.md) for a schedule, a CLI command or a system job.
4. `@spinajs/authz-queue` refuses a `@Job({ runAs: 'system' })` that has neither `access` nor a reason; see [Job authorization](../authz-queue/01-job-authorization.md).

## API

| Export | What it does |
| --- | --- |
| `@SystemTask(reason: string)` | Class decorator: records `reason` on the class |
| `systemTaskOf(target)` | The reason declared on `target` itself, else `undefined`. A reason on a base class does not count |

`@spinajs/cli`, `@spinajs/queue` and `@spinajs/scheduler` re-export `SystemTask`, so a command, job or schedule needs no import from `@spinajs/util`.

## Important behaviour

- To run as `SYSTEM`, a job also needs `@Job({ runAs: 'system' })`. A schedule or a CLI command has no principal and every check denies it: wrap its work in `authz().runAs(SYSTEM, '<reason>', fn)`.
- A subclass does not inherit the reason. Each class that runs as `SYSTEM` states its own.
- The mark is stored under a registry symbol (`Symbol.for('spinajs:system-task')`), so `systemTaskOf` also reads one set by another installed copy of `@spinajs/util`.

## Examples

### Refuse unexplained tasks in your own runner

```ts sample
import { SystemTask, systemTaskOf } from '@spinajs/util';

abstract class MaintenanceTask {
  public abstract run(): Promise<number>;
}

@SystemTask('removes expired sessions of every tenant')
class PurgeSessions extends MaintenanceTask {
  public async run() {
    return 3; // rows removed
  }
}

class RebuildIndex extends MaintenanceTask {
  public async run() {
    return 0;
  }
}

async function runTask(Task: new () => MaintenanceTask) {
  const reason = systemTaskOf(Task);
  if (!reason) {
    throw new Error(`${Task.name} needs @SystemTask(reason)`);
  }
  console.log(`${Task.name}: ${reason}`);
  return new Task().run();
}

async function main() {
  await runTask(PurgeSessions);
  // PurgeSessions: removes expired sessions of every tenant
  await runTask(RebuildIndex).catch((err: Error) => console.log(err.message));
  // RebuildIndex needs @SystemTask(reason)
}

void main();
```

## Related

- [Job authorization](../authz-queue/01-job-authorization.md): how a queue job gets its principal.
- [`@spinajs/scheduler`](../scheduler/README.md), [CLI commands](../cli/02-commands.md): the entry points that carry the mark.
