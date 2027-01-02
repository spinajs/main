import { DI } from '@spinajs/di';
import { Log, renderTemplate } from '@spinajs/log-common';
import { isPlainObject } from '@spinajs/util';
import sinon from 'sinon';

export interface LogLine {
  readonly level: 'error' | 'warn';
  readonly message: string;
}

/** Keeps the errors and warnings of the logger `name` in place of writing them, until `sinon.restore()`. */
export function logLines(name: string): LogLine[] {
  const lines: LogLine[] = [];
  const log = DI.resolve<Log>(Log, [name]);
  for (const level of ['error', 'warn'] as const) {
    sinon.stub(log, level).callsFake((...[fields, template]: unknown[]) => void lines.push({ level, message: renderTemplate(String(template), isPlainObject(fields) ? fields : {}) }));
  }
  return lines;
}
