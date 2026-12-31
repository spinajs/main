import { inspect } from 'util';
import { DI, Injectable, NewInstance } from '@spinajs/di';
import { Log, LogTarget } from '@spinajs/log';
import type { ICommonTargetOptions, ILogEntry } from '@spinajs/log';
import { createTestApp, disposeTestApps } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import type { Redis, RedisOptions } from 'ioredis';
import RedisMock from 'ioredis-mock';
import { RedisSessionConnection, RedisSessionStore } from '../src/index.js';

/** ioredis-mock instances share one keyspace per host:port, so the store's client and rawClient() see the same keys. */
class MockSessionConnection extends RedisSessionConnection {
  protected createClient(_url: string | undefined, options: RedisOptions): Redis {
    return new RedisMock(options) as unknown as Redis;
  }
}

/** An app whose store uses `Connection`; `session` replaces keys of `authn.session`. */
export const bootApp = (Connection: typeof RedisSessionConnection, session: Record<string, unknown> = {}): Promise<TestApp> =>
  createTestApp({
    config: {
      authn: { session: { service: 'RedisSessionStore', expiration: { service: 'SlidingExpiration', ttl: 60 }, ...session } },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    },
    register: (container) => container.register(Connection).as(RedisSessionConnection),
  });

/** The store of a new app over the shared ioredis-mock keyspace; the app before it is disposed. */
export async function bootStore(session: Record<string, unknown> = {}): Promise<RedisSessionStore> {
  await disposeStore();
  return (await bootApp(MockSessionConnection, session)).resolve(RedisSessionStore);
}

export const disposeStore = disposeTestApps;

export const printed = (value: unknown): string => [String(value), inspect(value, { depth: null, showHidden: true }), JSON.stringify(value) ?? ''].join(' ');

@NewInstance()
@Injectable('RecordingTarget')
class RecordingTarget extends LogTarget<ICommonTargetOptions> {
  public Lines: string[] = [];

  /** Printed at once: a later strip of an error must not hide what was logged. */
  public write(entry: ILogEntry): void {
    this.Lines.push(`${String(entry.Variables.level)} ${printed(entry.Variables)}`);
  }
}

/** The result of `op`, and the lines the store and its row reader logged while it ran, each with its level in front. */
export async function recorded<T>(op: () => Promise<T>): Promise<[T, string[]]> {
  const logs = ['redis-session-store', 'session-store'].map((name) => DI.resolve(Log, [name]));
  const recorders = logs.map((log) => log.addTarget({ name: 'Recorder', type: 'RecordingTarget' }) as RecordingTarget);
  try {
    const result = await op();
    return [result, recorders.flatMap((recorder) => recorder.Lines)];
  } finally {
    await Promise.all(logs.map((log) => log.removeTarget('Recorder')));
  }
}

/** The 8-character runs of `secrets` that `text` holds. */
export const leaks = (text: string, secrets: string[]): string[] =>
  secrets.flatMap((secret) => Array.from({ length: secret.length - 7 }, (_, i) => secret.slice(i, i + 8))).filter((run) => text.includes(run));

/** A client without key prefix over the same keyspace, to read and write keys as they are stored. */
export const rawClient = (): Redis => new RedisMock() as unknown as Redis;

/** Every session key in the keyspace (index sets left out), live or not yet evicted. */
export async function storedKeys(): Promise<string[]> {
  const keys = await rawClient().keys('session:*');
  return keys.map((k) => k.slice('session:'.length)).filter((id) => !id.includes(':'));
}
