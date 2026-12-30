import { DI, Injectable } from '@spinajs/di';
import { EmailVerificationStore } from '@spinajs/email-verification';
import '@spinajs/email-verification/register-schema';
import type { ILogEntry, MemoryTarget } from '@spinajs/log';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import type { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { FakeDynamo } from '@spinajs/dynamodb/testing';
import { DynamoDbEmailVerificationStore } from '../src/index.js';

// A store that gets a real client by mistake must fail here, not reach the developer's own AWS project.
Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_PROFILE: '', AWS_REGION: 'us-east-1', AWS_ENDPOINT_URL: 'http://127.0.0.1:9' });

export let fake = new FakeDynamo('pk');

@Injectable(EmailVerificationStore)
class FakeDynamoEmailVerificationStore extends DynamoDbEmailVerificationStore {
  protected override createClient(): DynamoDBClient {
    return fake;
  }
}

let app: TestApp | undefined;

export async function disposeStore(): Promise<void> {
  await app?.dispose();
  app = undefined;
}

/** A store over a fresh fake table; `options` is merged over `emailVerification.dynamodb`, `prepare` sets the fake up before boot. */
export async function bootStore(options: Record<string, unknown> = {}, prepare?: (fake: FakeDynamo) => void): Promise<DynamoDbEmailVerificationStore> {
  await disposeStore();
  fake = new FakeDynamo('pk');
  prepare?.(fake);
  app = await createTestApp({
    bootstrap: false,
    config: {
      emailVerification: { enabled: true, store: FakeDynamoEmailVerificationStore.name, dynamodb: { table: 'ev-test', ...options } },
      logger: { targets: [{ name: 'Memory', type: 'MemoryTarget' }], rules: [{ name: '*', level: 'trace', target: 'Memory' }] },
    },
  });
  return app.resolve(FakeDynamoEmailVerificationStore);
}

/** Every log entry since the boot. */
export const logEntries = (): ILogEntry[] => DI.resolve<MemoryTarget>('MemoryTarget').getRecords();
