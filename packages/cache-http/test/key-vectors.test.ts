import 'mocha';
import { expect } from 'chai';
import { DI } from '@spinajs/di';
import { RouteType, routeChainName } from '@spinajs/http';
import type { IActionLocalStoregeContext } from '@spinajs/http';
import { ResponseCacheKeys } from '../src/index.js';

const storage: IActionLocalStoregeContext = { requestId: 'r1', responseStart: new Date(0), responseEnd: new Date(0), responseTime: 0, realIp: undefined };

const answerTo = (url: string, headers: Record<string, string> = {}): Promise<unknown> =>
  DI.resolve(ResponseCacheKeys).keyOf({ namespace: routeChainName({ Type: RouteType.GET }, '/items'), scope: 'shared', vary: ['x-region'] }, { originalUrl: url, headers }, storage);

describe('response cache key vectors', () => {
  it('keeps the key of fixed requests', async () => {
    expect(await answerTo('/items?page=1', { accept: 'application/json' })).to.deep.eq({ key: 'TxKYBwmM6xqeRX2lIYfu6X31CWZ1dS2fOHhOtc_9GYQ' });
    expect(await answerTo('/items?q=zażółć%20gęślą', { accept: 'text/html', 'x-region': 'eu' })).to.deep.eq({ key: 'ZSHuaFly5JSsD_tBXWHYS4ei7sVM3dS1vQfV-4EqyTA' });
    expect(await answerTo('/items?q=\u{1F600}')).to.deep.eq({ key: 'drwQIpa6vaEeor7xE4TGhqcTYOGHkkYJZkIG0Wyt5tc' });
  });
});
