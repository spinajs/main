// TODO(spinajs-4): imports a name @spinajs/util no longer has, see docs/codemods/04-removed-names.md
import { groupBy, sleep, _chain as chain, type ChainStep } from '@spinajs/util';
import { Orm } from '@spinajs/orm';
// TODO(spinajs-4): imports a name @spinajs/http no longer has, see docs/codemods/04-removed-names.md
import type { UuidVersion } from '@spinajs/http';
import * as util from '@spinajs/util';
import { groupBy as lodashGroupBy } from 'lodash';
import { DynamoDbEmailVerificationStore } from '@spinajs/email-verification-dynamodb';
import { RedisEmailVerificationStore } from '@spinajs/email-verification-redis';
import { DynamoDbSessionProvider } from '@spinajs/session-provider-dynamodb';
import { RedisSessionStore } from '@spinajs/session-provider-redis';

export const names = [groupBy, sleep, chain, Orm, util, lodashGroupBy];
export type Types = [ChainStep, UuidVersion];

export class MySessionStore extends RedisSessionStore {
  // TODO(spinajs-4): RedisSessionStore no longer calls createClient(): move it to a subclass of RedisSessionConnection, see docs/codemods/04-removed-names.md#members
  protected createClient() {
    return super.createClient();
  }
}

export class MyVerificationStore extends RedisEmailVerificationStore {
  // TODO(spinajs-4): RedisEmailVerificationStore no longer calls clientOptions(): move it to a subclass of RedisEmailVerificationConnection, see docs/codemods/04-removed-names.md#members
  protected clientOptions() {
    return { ...super.clientOptions(), connectionName: 'verdicts' };
  }

  // TODO(spinajs-4): RedisEmailVerificationStore no longer calls createClient(): move it to a subclass of RedisEmailVerificationConnection, see docs/codemods/04-removed-names.md#members
  protected createClient() {
    return super.createClient();
  }
}

export class MyDynamoStore extends DynamoDbSessionProvider {
  // TODO(spinajs-4): DynamoDbSessionProvider no longer calls checkSessionTable(): create the table yourself and set createTable to false, see docs/codemods/04-removed-names.md#members
  protected async checkSessionTable() {
    return {};
  }

  // TODO(spinajs-4): DynamoDbSessionProvider no longer calls createSessionTable(): create the table yourself and set createTable to false, see docs/codemods/04-removed-names.md#members
  protected createSessionTable() {
    return Promise.resolve();
  }
}

export class MyDynamoVerificationStore extends DynamoDbEmailVerificationStore {
  // TODO(spinajs-4): DynamoDbEmailVerificationStore no longer calls createTable(): create the table yourself and set createTable to false, see docs/codemods/04-removed-names.md#members
  protected async createTable() {}
}
