# SOCK003

**Handler result returns more than the contract promises.** Severity: warning. Reported by: `spinajs doctor`.

## What it finds

A handler result that returns more than the contract promises: a field the contract does not declare, or a type the contract does not allow.

## Why it matters

A client typed from the contract reads the result with the contract's types. In the Example it expects a string `id` and receives a number. See [SOCK001-SOCK006 details](../doctor.md#sock001-sock006-details).

## Example

```ts sample
// src/sockets/tasks.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface TaskInput {
  text: string;
}

export interface TaskRef {
  id: string;
}

export const tasksContract = defineContract<{ commands: { 'tasks.add': [TaskInput, TaskRef] }; events: {} }>('tasks.v1');

export class SavedTask {
  public id: number;
}

@SocketController('tasks', { contract: tasksContract })
@SocketAccess('tasks:write')
export class TasksSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() task: TaskInput): Promise<SavedTask> {
    return { id: task.text.length };
  }
}
```

## Fix

Return the contract's result type:

```ts sample
// src/sockets/tasks.ts
import { BaseSocketController, Command, Payload, SocketAccess, SocketController } from '@spinajs/http-socket';
import { defineContract } from '@spinajs/http-socket-common';

export interface TaskInput {
  text: string;
}

export interface TaskRef {
  id: string;
}

export const tasksContract = defineContract<{ commands: { 'tasks.add': [TaskInput, TaskRef] }; events: {} }>('tasks.v1');

@SocketController('tasks', { contract: tasksContract })
@SocketAccess('tasks:write')
export class TasksSocket extends BaseSocketController {
  @Command('add')
  public async add(@Payload() task: TaskInput): Promise<TaskRef> {
    return { id: String(task.text.length) };
  }
}
```

## Output

```text
warning SOCK003  src/sockets/tasks.ts:18:1  TasksSocket: result-mismatch: tasks.add: tasks.add.id type changed from "string" to "number"
```

## Related

- [SOCK002](SOCK002.md): a handler payload that accepts less than the contract.
- [Typed contracts](../../http-socket-common/06-typed-contracts.md).
- [All diagnostic codes](README.md).
