import { Injectable } from '@spinajs/di';
import { SessionProvider } from '@spinajs/authn-session';
import { createTestApp } from '@spinajs/testing';
import type { TestApp } from '@spinajs/testing';
import { paginateScan } from '@aws-sdk/client-dynamodb';
import type { DynamoDBClient, DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import { FakeDynamo } from '@spinajs/dynamodb/testing';
import { DynamoDbSessionProvider } from '../src/index.js';

// A store that gets a real client by mistake must fail here, not reach the developer's own AWS project.
Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_PROFILE: '', AWS_REGION: 'us-east-1', AWS_ENDPOINT_URL: 'http://127.0.0.1:9' });

/** One table shared by every boot, as a real table outlives the process. */
export const fake = new FakeDynamo('SessionId');

@Injectable(SessionProvider)
class FakeDynamoSessionProvider extends DynamoDbSessionProvider {
  // A config with an endpoint (the opt-in integration run) gets a real client.
  protected override createClient(cfg: DynamoDBClientConfig): DynamoDBClient {
    return cfg.endpoint ? super.createClient(cfg) : fake;
  }
}

let app: TestApp | undefined;

export async function disposeStore(): Promise<void> {
  await app?.dispose();
  app = undefined;
}

/**
 * The store over the shared fake table (or a real endpoint given in `aws.config`); `session` is merged over
 * `authn.session`, `prepare` sets the fake up before the boot.
 */
export async function bootStore({ aws, ...session }: { aws?: Record<string, unknown>; [key: string]: unknown } = {}, prepare?: () => void): Promise<DynamoDbSessionProvider> {
  await disposeStore();
  fake.around = undefined;
  fake.pageSize = 2;
  fake.sent.length = 0;
  prepare?.();

  app = await createTestApp({
    bootstrap: false,
    config: {
      // `service` last: the kit's harness names the plain store, which would open a real client.
      authn: { session: { expiration: { service: 'SlidingExpiration', ttl: 60 }, ...session, aws: { table: 'rbac_sessions', ...aws }, service: FakeDynamoSessionProvider.name } },
      logger: {
        targets: [{ name: 'Memory', type: 'MemoryTarget' }],
        rules: [{ name: '*', level: 'trace', target: 'Memory' }],
      },
    },
  });
  return app.resolve(FakeDynamoSessionProvider);
}

const internals = (store: DynamoDbSessionProvider) => store as unknown as { DynamoDb: DynamoDBClient; Table: string };

/** Every SessionId in the table, live or not yet removed by TTL. */
export async function storedKeys(store: DynamoDbSessionProvider): Promise<string[]> {
  const { DynamoDb, Table } = internals(store);
  const keys: string[] = [];
  for await (const page of paginateScan({ client: DynamoDb }, { TableName: Table, ConsistentRead: true })) {
    keys.push(...(page.Items ?? []).map((i) => i.SessionId.S!));
  }
  return keys;
}
