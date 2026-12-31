import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget, type ICommonTargetOptions, type ILogEntry } from '@spinajs/log';

@NewInstance()
@Injectable('WorkflowLogRecorder')
export class LogRecorder extends LogTarget<ICommonTargetOptions> {
  public entries: ILogEntry[] = [];

  public write(entry: ILogEntry): void {
    this.entries.push(entry);
  }

  /** The fields of every entry, its rendered `message` among them. */
  public get lines(): Record<string, unknown>[] {
    return this.entries.map((e) => e.Variables);
  }
}

/** Records what the logger `name` writes. Call it after `Log.clearLoggers()` and the boot, before the code under test resolves its logger. */
export const recordLog = (name = 'WORKFLOW'): LogRecorder => DI.resolve(Log, [name]).addTarget({ name: 'Recorder', type: 'WorkflowLogRecorder' }, { level: 'info' }) as LogRecorder;
