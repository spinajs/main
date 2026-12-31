import { inspect } from 'node:util';
import { Config } from '@spinajs/configuration';
import { DI, Injectable, NewInstance, Singleton } from '@spinajs/di';
import { Log, LogTarget, Logger } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { RedisConnection } from '../src/index.js';
import type { RedisConnectionOptions } from '../src/index.js';

@Singleton()
@Injectable()
export class SampleRedisConnection extends RedisConnection {
  @Config('sample.redis')
  protected Options: RedisConnectionOptions;

  @Logger('sample-redis')
  protected Log: Log;
}

export const printed = (value: unknown): string => inspect(value, { depth: null, showHidden: true });

/** Keeps each line as text: an error that is cleaned after it was logged must not look clean here. */
@NewInstance()
@Injectable('RedisLineTarget')
export class RedisLineTarget extends LogTarget<ICommonTargetOptions> {
  public readonly lines: string[] = [];

  public write(entry: ILogEntry): void {
    this.lines.push(printed(entry.Variables));
  }
}

/** An app with `sample.redis` set to `redis`, and the lines its connection logs. */
export async function sampleApp(redis: Record<string, unknown>): Promise<{ app: TestApp; lines: string[] }> {
  const app = await createTestApp({
    config: {
      sample: { redis },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    },
  });
  const target = DI.resolve(Log, ['sample-redis']).addTarget({ name: 'Lines', type: 'RedisLineTarget' }, { level: 'trace' }) as RedisLineTarget;
  return { app, lines: target.lines };
}
