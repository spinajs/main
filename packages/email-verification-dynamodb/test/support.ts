import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import '@spinajs/email-verification/register-schema';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { FakeDynamo } from '@spinajs/dynamodb/testing';
import { DynamoDbEmailVerificationStore } from '../src/index.js';

// A store that gets a real client by mistake must fail here, not reach the developer's own AWS project.
Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_PROFILE: '', AWS_REGION: 'us-east-1', AWS_ENDPOINT_URL: 'http://127.0.0.1:9' });

let dynamodbOptions: Record<string, unknown> = {};

export class DynamoStoreTestConfiguration extends FrameworkConfiguration {
  protected onLoad(): unknown {
    return {
      emailVerification: { enabled: true, store: 'FakeDynamoEmailVerificationStore', dynamodb: { table: 'ev-test', ...dynamodbOptions } },
      logger: { targets: [{ name: 'Empty', type: 'BlackHoleTarget' }], rules: [{ name: '*', level: 'trace', target: 'Empty' }] },
    };
  }
}

export let fake = new FakeDynamo('pk');

@Injectable(EmailVerificationStore)
class FakeDynamoEmailVerificationStore extends DynamoDbEmailVerificationStore {
  protected override createClient(): DynamoDBClient {
    return fake;
  }
}

const OWNED: unknown[] = [Configuration, DynamoStoreTestConfiguration, EmailVerificationStore, FakeDynamoEmailVerificationStore];
let registered = false;
let current: DynamoDbEmailVerificationStore | undefined;

export async function disposeStore(): Promise<void> {
  await current?.dispose();
  current = undefined;
  for (const t of OWNED) DI.uncache(t as never);
}

/** A store over a fresh fake table; `options` is merged over `emailVerification.dynamodb`, `prepare` sets the fake up before boot. */
export async function bootStore(options: Record<string, unknown> = {}, prepare?: (fake: FakeDynamo) => void): Promise<DynamoDbEmailVerificationStore> {
  await disposeStore();
  fake = new FakeDynamo('pk');
  prepare?.(fake);
  if (!registered) {
    DI.register(DynamoStoreTestConfiguration).as(Configuration);
    registered = true;
  }
  dynamodbOptions = options;
  await DI.resolve(Configuration);
  current = await DI.resolve(FakeDynamoEmailVerificationStore);
  return current;
}

/** Records the store logger's warnings; the `@Logger` getter caches one logger for every store instance. */
export function captureWarnings(store: DynamoDbEmailVerificationStore): { messages: string[]; restore: () => void } {
  const log = (store as unknown as { Log: { warn: (...args: unknown[]) => void } }).Log;
  const original = log.warn;
  const messages: string[] = [];
  log.warn = (...args: unknown[]) => {
    messages.push(args.map(String).join(' '));
  };
  return { messages, restore: () => (log.warn = original) };
}
