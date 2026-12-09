import { Schedule, ScheduledTask } from '@spinajs/scheduler';
import { SystemTask } from '@spinajs/util';
import { Todo } from '../models/Todo.js';

@Schedule('todos-report', { every: '1h' })
@SystemTask('Counts every todo for the hourly report; no user starts it')
export class TodosReport extends ScheduledTask {
  public async execute(): Promise<{ todos: number }> {
    return { todos: await Todo.count() };
  }
}
