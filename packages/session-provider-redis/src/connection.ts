import '@spinajs/authn-session/register-schema';
import { Config } from '@spinajs/configuration';
import { Injectable, Singleton } from '@spinajs/di';
import { Logger, Log } from '@spinajs/log';
import { RedisConnection } from '@spinajs/redis';
import type { RedisConnectionOptions } from '@spinajs/redis';

/** The connection of RedisSessionStore, opened from `authn.session.redis`. */
@Singleton()
@Injectable()
export class RedisSessionConnection extends RedisConnection {
  @Config('authn.session.redis')
  protected Options: RedisConnectionOptions;

  @Logger('redis-session-store')
  protected Log: Log;
}
