import { Configuration, FrameworkConfiguration } from '@spinajs/configuration';
import type { IConfigLike } from '@spinajs/configuration';
import { DI, Injectable } from '@spinajs/di';
import { SessionIssuer } from '@spinajs/authn/contracts';
import { AbsoluteExpiration, DefaultSessionIssuer, SessionExpirationProvider, SessionProvider, SlidingCappedExpiration, SlidingExpiration } from '@spinajs/authn-session';
import { ScanCommand } from '@aws-sdk/client-dynamodb';
import type { AttributeValue, DynamoDBClient, DynamoDBClientConfig } from '@aws-sdk/client-dynamodb';
import _ from 'lodash';
import { FakeDynamo } from '@spinajs/dynamodb/testing';
import { DynamoDbSessionProvider } from '../src/index.js';

// A store that gets a real client by mistake must fail here, not reach the developer's own AWS project.
Object.assign(process.env, { AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_PROFILE: '', AWS_REGION: 'us-east-1', AWS_ENDPOINT_URL: 'http://127.0.0.1:9' });

let sessionOverrides: Record<string, unknown> = {};

export class DynamoSessionTestConfiguration extends FrameworkConfiguration {
  protected onLoad(): IConfigLike {
    return _.merge(
      {
        authn: {
          session: {
            expiration: { service: 'SlidingExpiration', ttl: 60 },
            aws: { table: 'rbac_sessions' },
          },
        },
        logger: {
          targets: [{ name: 'Empty', type: 'BlackHoleTarget' }],
          rules: [{ name: '*', level: 'trace', target: 'Empty' }],
        },
      },
      // `service` last: the kit's harness names the plain store, which would open a real client.
      { authn: { session: { ...sessionOverrides, service: 'FakeDynamoSessionProvider' } } },
    );
  }
}

/** One table shared by every boot, as a real table outlives the process. */
export const fake = new FakeDynamo('SessionId');

@Injectable(SessionProvider)
class FakeDynamoSessionProvider extends DynamoDbSessionProvider {
  // A config with an endpoint (the opt-in integration run) gets a real client.
  protected override createClient(cfg: DynamoDBClientConfig): DynamoDBClient {
    return cfg.endpoint ? super.createClient(cfg) : fake;
  }
}

/** Types these tests resolve; uncached between boots instead of a blanket DI.clearCache(). */
const OWNED_TYPES: unknown[] = [Configuration, DynamoSessionTestConfiguration, SessionProvider, FakeDynamoSessionProvider, SessionExpirationProvider, AbsoluteExpiration, SlidingExpiration, SlidingCappedExpiration, DefaultSessionIssuer, SessionIssuer];

let registered = false;
let current: DynamoDbSessionProvider | undefined;

async function shutdown(): Promise<void> {
  if (current) {
    await current.dispose();
    current = undefined;
  }
  for (const t of OWNED_TYPES) {
    DI.uncache(t as never);
  }
  fake.around = undefined;
  fake.pageSize = 2;
  fake.sent.length = 0;
}

/**
 * The store over the shared fake table (or a real endpoint given in `aws.config`); `session` is merged over
 * `authn.session`, `prepare` sets the fake up before the boot.
 */
export async function bootStore(session: Record<string, unknown> = {}, prepare?: () => void): Promise<DynamoDbSessionProvider> {
  await shutdown();
  prepare?.();
  if (!registered) {
    // The configuration loader reads every @spinajs package's config; without this it tries their CommonJS builds.
    DI.register(DynamoSessionTestConfiguration).as(Configuration);
    registered = true;
  }

  sessionOverrides = session;
  await DI.resolve(Configuration);
  current = await DI.resolve(FakeDynamoSessionProvider);
  return current;
}

export const disposeStore = shutdown;

const internals = (store: DynamoDbSessionProvider) => store as unknown as { DynamoDb: DynamoDBClient; Table: string };

/** Every SessionId in the table, live or not yet removed by TTL. */
export async function storedKeys(store: DynamoDbSessionProvider): Promise<string[]> {
  const { DynamoDb, Table } = internals(store);
  const keys: string[] = [];
  let start: Record<string, AttributeValue> | undefined;
  do {
    const page = await DynamoDb.send(new ScanCommand({ TableName: Table, ConsistentRead: true, ExclusiveStartKey: start }));
    keys.push(...(page.Items ?? []).map((i) => i.SessionId.S!));
    start = page.LastEvaluatedKey;
  } while (start);
  return keys;
}
