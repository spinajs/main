import { Config } from '@spinajs/configuration';
import { Injectable, Singleton } from '@spinajs/di';
import { Log, Logger } from '@spinajs/log-common';
import { RedisConnection } from '@spinajs/redis';
import type { RedisConnectionOptions } from '@spinajs/redis';

/** The connection of the store. Register a subclass `.as(RedisEmailVerificationConnection)` to build the client another way. */
@Singleton()
@Injectable()
export class RedisEmailVerificationConnection extends RedisConnection {
  @Config('emailVerification.redis')
  protected Options: RedisConnectionOptions;

  @Logger('email-verification')
  protected Log: Log;
}
