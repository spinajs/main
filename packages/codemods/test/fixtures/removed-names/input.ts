import { groupBy, sleep, _chain as chain, type ChainStep } from '@spinajs/util';
import { Orm } from '@spinajs/orm';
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
  protected createClient() {
    return super.createClient();
  }
}

export class MyVerificationStore extends RedisEmailVerificationStore {
  protected clientOptions() {
    return { ...super.clientOptions(), connectionName: 'verdicts' };
  }

  protected createClient() {
    return super.createClient();
  }
}

export class MyDynamoStore extends DynamoDbSessionProvider {
  protected async checkSessionTable() {
    return {};
  }

  protected createSessionTable() {
    return Promise.resolve();
  }
}

export class MyDynamoVerificationStore extends DynamoDbEmailVerificationStore {
  protected async createTable() {}
}
