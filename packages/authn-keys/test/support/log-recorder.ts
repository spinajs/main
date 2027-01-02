import { Injectable, NewInstance } from '@spinajs/di';
import { LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';

/** Keeps what one logger writes. Attach it with `addTarget({ name, type: 'KeysLogRecorder' }, { level })`. */
@NewInstance()
@Injectable('KeysLogRecorder')
export class LogRecorder extends LogTarget<ICommonTargetOptions> {
  public readonly entries: ILogEntry[] = [];

  public write(entry: ILogEntry): void {
    this.entries.push(entry);
  }
}
