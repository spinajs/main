import 'mocha';
import { expect } from 'chai';
import { CacheScope } from '@spinajs/cache';
import { Configuration } from '@spinajs/configuration';
import { DI } from '@spinajs/di';
import type { IContainer } from '@spinajs/di';
import { BaseController, BasePath, Get, Ok, RouteMiddleware } from '@spinajs/http';
import { Log } from '@spinajs/log-common';
import { ResponseCache, ResponseCacheKeyPart } from '../src/index.js';
import { SILENT_LOGGER, run, runs, useServer } from './support/server.js';

const PUBLIC = 'the test reply is the same for every caller';

/** Fails every call of the cache; a request without a key never gets there. */
class FailingScope extends CacheScope {
  public segments(): never {
    throw new Error('the cache scope failed');
  }
}

class FailingKeyPart extends ResponseCacheKeyPart {
  public partOf(storage: object): string | undefined {
    if (Reflect.get(storage, 'Fail') === 'key') throw new Error('the key part failed');
    return undefined;
  }
}

class Shaper extends RouteMiddleware {
  public static readonly PerPrincipalReply = true;

  public isEnabled(route: { Method: string | symbol }): boolean {
    return route.Method === 'shaped';
  }
}

@BasePath('unlogged')
class Unlogged extends BaseController {
  @Get('own')
  @ResponseCache({ ttl: '1m' })
  public own() {
    return new Ok({ run: run('own') });
  }

  @Get('shaped')
  @ResponseCache({ ttl: '1m', scope: 'shared', sharedBecause: PUBLIC })
  public shaped() {
    return new Ok({ run: run('shaped') });
  }
}

describe('@ResponseCache when its logger cannot be made', function () {
  this.timeout(60000);

  const { server, get } = useServer(
    [Unlogged],
    (c: IContainer) => {
      c.register(FailingScope).as(CacheScope);
      c.register(FailingKeyPart).as(ResponseCacheKeyPart);
      c.register(Shaper).as(RouteMiddleware);
    },
    ['Shaper'],
  );

  before(async () => {
    const config = await server.app!.resolve(Configuration);
    config.set('logger.rules', [...SILENT_LOGGER.rules, { name: 'cache', level: 'warn', target: 'NoSuchTarget' }]);
    // makes the next line of each logger read the rules again
    await Log.clearLoggers();
  });

  it('has a logger that throws', () => {
    expect(() => DI.resolve(Log, ['cache'])).to.throw('NoSuchTarget');
  });

  for (const [what, path, headers] of [
    ['has no key', 'own', {}],
    ['has a key part that throws', 'own', { 'x-user': 'ann', 'x-fail': 'key' }],
    ['finds the cache failing', 'own', { 'x-user': 'ann' }],
    ['is never answered from the store', 'shaped', {}],
  ] as const) {
    it(`answers each request that ${what}`, async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 3; i += 1) statuses.push((await get(`/unlogged/${path}`, headers)).status);
      expect([statuses, runs.get(path)]).to.deep.eq([[200, 200, 200], 3]);
    });
  }
});
