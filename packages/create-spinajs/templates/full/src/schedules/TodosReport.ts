import { Schedule, ScheduledTask } from '@spinajs/scheduler';
import { Todo } from '../models/Todo.js';

@Schedule('todos-report', { every: '1h' })
export class TodosReport extends ScheduledTask {
  public async execute(): Promise<{ todos: number }> {
    return { todos: await Todo.count() };
  }
}
