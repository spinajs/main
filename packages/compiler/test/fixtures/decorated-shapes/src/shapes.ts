import { CliCommand, Command } from '@spinajs/cli';
import { Migration, OrmDriver, OrmMigration } from '@spinajs/orm';
import { Event, Job, QueueEvent, QueueJob } from '@spinajs/queue';
import { Schedule, ScheduledTask } from '@spinajs/scheduler';

declare function Workflow(name: string): ClassDecorator;

@Event()
@Job()
export class EventThenJob extends QueueJob {
  public async execute(): Promise<void> {}
}

@Job()
export abstract class AbstractJob extends QueueJob {}

@Event()
export abstract class AbstractEvent extends QueueEvent {}

@Schedule('abstract-schedule')
export abstract class AbstractSchedule extends ScheduledTask {}

@Schedule('kept-schedule')
export class KeptSchedule extends ScheduledTask {}

@Migration('default')
export abstract class AbstractMigration extends OrmMigration {}

@Migration('default')
export class KeptMigration extends OrmMigration {
  public async up(_: OrmDriver): Promise<void> {}
  public async down(_: OrmDriver): Promise<void> {}
}

@Command('shapes:abstract')
export abstract class AbstractCommand extends CliCommand {}

@Command('shapes:kept')
export class KeptCommand extends CliCommand {
  public async execute(): Promise<void> {}
}

@Workflow('abstract-flow')
export abstract class AbstractFlow {}

@Workflow('kept-flow')
export class KeptFlow {}
